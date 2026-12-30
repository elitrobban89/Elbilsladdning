package se.elitrobban.elbilsladdning.service;

import org.springframework.stereotype.Service;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.ReturnTrip;
import se.elitrobban.elbilsladdning.model.RoadRoute;
import se.elitrobban.elbilsladdning.model.RouteResponse;
import se.elitrobban.elbilsladdning.model.RouteStop;
import se.elitrobban.elbilsladdning.model.StationDto;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Planerar laddstopp längs den verkliga körvägen.
 *
 * <p><b>Till 2026-12-19 räknades allt på fågelvägen.</b> En Volvo EX30 (cirka 29 mil i
 * verkligheten) Stockholm–Malmö fick sitt enda stopp i Vetlanda "256 km från start", men dit
 * är det 344 km på väg. Stockholm–Umeå fick stoppet mitt ute i havet, och därmed inget alls.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class RouteService {

    /** Planerad etapp som andel av WLTP: lämnar marginal för vinter och motorväg. */
    static final double HOP_SHARE = 0.75;

    /** Så långt bilen når i verkligheten, samma 85 % av WLTP som appen visar. En etapp får aldrig bli längre. */
    static final double REACH_SHARE = 0.85;

    /** Så stark ska laddaren vara för att duga som stopp på vägen, om bilen klarar det. */
    static final double FAST_KW = 40;

    private final OcmService ocmService;
    private final OperatorPriceService operatorPrices;
    private final RoadRouteService roads;

    public RouteService(OcmService ocmService, OperatorPriceService operatorPrices, RoadRouteService roads) {
        this.ocmService = ocmService;
        this.operatorPrices = operatorPrices;
        this.roads = roads;
    }

    /** En station med sin plats längs vägen och avstickaren dit, i körda kilometer. */
    private record Candidate(StationDto station, double alongKm, double detourKm) {}

    /** Stoppen på en väg, och hur långt bilen kört sedan senaste laddningen när den är framme. */
    private record Leg(double totalKm, int stopsNeeded, List<RouteStop> stops, double usedKm) {}

    public RouteResponse plan(double startLat, double startLon, double endLat, double endLon, CarSpec car) {
        Leg out = drive(roads.route(startLat, startLon, endLat, endLon), car, 0);
        return new RouteResponse(round(out.totalKm()), out.stopsNeeded(), car.name(), out.stops(),
                batteryLeft(out.usedKm(), car), null);
    }

    /**
     * Tur och retur. Hemresan börjar med det som är kvar i batteriet vid destinationen, så svaret
     * säger om man behöver ladda på tillbakavägen när man inte kan ladda där man är.
     */
    public RouteResponse planReturn(double startLat, double startLon, double endLat, double endLon, CarSpec car) {
        Leg out = drive(roads.route(startLat, startLon, endLat, endLon), car, 0);
        Leg back = drive(roads.route(endLat, endLon, startLat, startLon), car, out.usedKm());
        return new RouteResponse(round(out.totalKm()), out.stopsNeeded(), car.name(), out.stops(),
                batteryLeft(out.usedKm(), car),
                new ReturnTrip(round(back.totalKm()), back.stopsNeeded(), back.stops(),
                        batteryLeft(back.usedKm(), car), back.totalKm() <= car.rangeKm() * HOP_SHARE));
    }

    /** Batteri kvar i procent, räknat på räckvidden i verkligheten. */
    private static int batteryLeft(double usedKm, CarSpec car) {
        return (int) Math.max(0, Math.round(100 * (1 - usedKm / (car.rangeKm() * REACH_SHARE))));
    }

    /** @param usedKm så långt bilen redan kört på batteriet när den här vägen börjar, 0 = fullt */
    private Leg drive(RoadRoute road, CarSpec car, double usedKm) {
        double totalKm = road.totalKm();
        double hopKm = car.rangeKm() * HOP_SHARE;

        List<RouteStop> stops = new ArrayList<>();
        int order = 0;
        double posKm = 0;      // var på vägen bilen senast laddade
        double detourKm = usedKm;   // vägen tillbaka till rutten därifrån, först det som redan är kört

        // Ett stopp i taget: nästa etapp räknas från stationen som faktiskt valdes, inte från
        // den tänkta punkten. Ligger stationen tidigt blir det ett stopp till i stället för en
        // sista sträcka som är för lång.
        while (detourKm + totalKm - posKm > hopKm) {
            double left = detourKm + totalKm - posKm;
            double legKm = left / Math.ceil(left / hopKm);
            // Varje stopp ska föra resan framåt. Kommer man med urladdat batteri får det första ligga direkt.
            boolean arrivedUsed = order == 0 && usedKm > 0;
            double minKm = arrivedUsed ? 0 : posKm + hopKm * 0.2;
            double targetKm = Math.max(minKm, posKm + legKm - detourKm);

            Candidate best = findStation(road, car, targetKm, minKm, posKm - detourKm, hopKm, arrivedUsed);
            order++;
            if (best == null) {
                posKm = targetKm;
                detourKm = 0;
                continue;
            }
            stops.add(new RouteStop(order, round(best.alongKm()), withPrice(best.station())));
            posKm = best.alongKm();
            detourKm = best.detourKm();
        }

        return new Leg(totalKm, order, stops, detourKm + totalKm - posKm);
    }

    /**
     * Snabbaste stationen nära punkten som bilen når. Saknas laddare inom 15 km vidgas
     * sökningen, sedan provas en punkt tidigare på vägen, och sist 80 km. Ett stopp en bit från
     * rutten är bättre än inget, men bara om räckvidden räcker dit.
     */
    private Candidate findStation(RoadRoute road, CarSpec car, double targetKm, double minKm,
                                  double chargedAtKm, double hopKm, boolean inTown) {
        double maxKm = chargedAtKm + car.rangeKm() * REACH_SHARE;
        double earlierKm = Math.max(minKm, targetKm - hopKm * 0.25);
        double[][] searches = {{targetKm, 15}, {targetKm, 40}, {earlierKm, 40}, {targetKm, 80}};

        // En vanlig laddare tar många timmar, så den tas bara när ingen av sökningarna ger en snabbladdare.
        double fastKw = Math.min(FAST_KW, car.maxDcKw());
        Candidate slow = null;
        // Mitt i en stad är de 15 närmaste laddarna ofta bara AC, så där söks snabbladdarna för sig först.
        if (inTown) {
            double[] p = road.pointAt(targetKm);
            Candidate dc = best(ocmService.findNearbyDc(p[0], p[1], car), road, minKm, maxKm);
            if (dc != null) return dc;
        }
        for (double[] search : searches) {
            double[] p = road.pointAt(search[0]);
            int radius = (int) search[1];
            List<StationDto> found = radius == 15
                    ? ocmService.findNearby(p[0], p[1], car)
                    : ocmService.findNearby(p[0], p[1], car, radius);
            Candidate best = best(found, road, minKm, maxKm);
            if (best == null) continue;
            if (best.station().maxEffKw() >= fastKw) return best;
            if (slow == null) slow = best;
        }
        return slow;
    }

    private static Candidate best(List<StationDto> found, RoadRoute road, double minKm, double maxKm) {
        return found.stream()
                .map(s -> candidate(road, s))
                .filter(c -> c.alongKm() >= minKm && c.alongKm() + c.detourKm() <= maxKm)
                .max(Comparator.comparingDouble((Candidate c) -> c.station().maxEffKw())
                        .thenComparingDouble(c -> -c.detourKm()))
                .orElse(null);
    }

    private static Candidate candidate(RoadRoute road, StationDto s) {
        RoadRoute.Position pos = road.nearest(s.lat(), s.lon());
        // OCM mäter från sökpunkten. Appen visar talet som "km från rutten", så det ska vara det.
        StationDto fromRoad = new StationDto(s.name(), s.address(), pos.offRoadKm(), s.lat(), s.lon(),
                s.maxEffKw(), s.stationKw(), s.connectorType(), s.operator(), s.usageCost(),
                s.chargepricePerKwh(), s.connectorCount(), s.ocmId(), s.country());
        return new Candidate(fromRoad, pos.alongKm(), pos.offRoadKm() * RoadRouteService.ROAD_FACTOR);
    }

    private static double round(double km) {
        return Math.round(km * 10.0) / 10.0;
    }

    // Route stops skip the /stations price pipeline — the static operator table
    // is free to consult and good enough for a per-stop price estimate
    private StationDto withPrice(StationDto s) {
        if (s.chargepricePerKwh() != null && !s.chargepricePerKwh().isBlank()) return s;
        if (s.abroad()) return s;   // tabellens priser är svenska
        String price = operatorPrices.getApproxPrice(s.operator(), s.name());
        if (price == null) return s;
        return new StationDto(s.name(), s.address(), s.distanceKm(), s.lat(), s.lon(),
                s.maxEffKw(), s.stationKw(), s.connectorType(), s.operator(), s.usageCost(),
                price, s.connectorCount(), s.ocmId(), s.country());
    }
}
