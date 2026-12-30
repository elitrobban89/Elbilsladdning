package se.elitrobban.elbilsladdning.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import se.elitrobban.elbilsladdning.data.CarDatabase;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.EvSpecEntity;
import se.elitrobban.elbilsladdning.repository.EvSpecRepository;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** @author Robert Andersson Kopler */
@Service
public class CarSpecService {

    private static final Logger log = LoggerFactory.getLogger(CarSpecService.class);
    private static final long CACHE_TTL_MS = 10 * 60 * 1000L;   // CarAdvice läser samma tabell direkt, så listorna får inte skilja länge

    private final EvSpecRepository evSpecRepo;
    private volatile List<CarSpec> cache;
    private volatile long cacheTime = 0;

    public CarSpecService(EvSpecRepository evSpecRepo) {
        this.evSpecRepo = evSpecRepo;
    }

    public List<CarSpec> getCars() {
        long now = System.currentTimeMillis();
        if (cache != null && now - cacheTime < CACHE_TTL_MS) return cache;
        try {
            // NULL i car_type raknas som elbil, precis som CarAdvice gor pa samma tabell -
            // annars ar 58 bilar osynliga har men synliga dar. Se EvSpecRepository.
            List<EvSpecEntity> rows = evSpecRepo.findElbilar();
            if (!rows.isEmpty()) {
                // Deduplicate: one entry per car_name, keep the variant with highest rangeKm
                Map<String, EvSpecEntity> best = new LinkedHashMap<>();
                for (EvSpecEntity e : rows) {
                    String name = e.getCarName() != null ? e.getCarName() : "";
                    EvSpecEntity prev = best.get(name);
                    if (prev == null || (e.getRangeKm() != null &&
                            (prev.getRangeKm() == null || e.getRangeKm() > prev.getRangeKm()))) {
                        best.put(name, e);
                    }
                }
                java.util.Set<String> namn = best.keySet();
                cache = best.values().stream().map(this::toCarSpec)
                        .map(c -> medVersionsnamn(c, namn))
                        .toList();
                cacheTime = now;
                log.debug("CarSpecService: loaded {} unique EVs from database", cache.size());
                return cache;
            }
        } catch (Exception e) {
            log.warn("CarSpecService: DB unavailable, falling back to hardcoded list — {}", e.getMessage());
        }
        return CarDatabase.CARS;
    }

    /**
     * Versionsnamn som ev_spec saknar. ev-database.org kallar MG ZS EV med 72,6 kWh bara
     * "MG ZS EV", fast det är versionen som säljs som <b>Long Range</b> — och det är så den står
     * på Blocket ("EV Long Range 70 kWh"), medan den lilla heter "MG ZS EV 44.5 kWh" (2026-12-13).
     *
     * <p>Varje regel är låst till ett batterispann: ändras raden i databasen får namnet aldrig
     * hamna på en annan bil. Och finns det redan en rad med det nya namnet byts ingenting, så att
     * två bilar aldrig får samma namn.
     */
    record Versionsnamn(String namn, double minKwh, double maxKwh, String nyttNamn) {}
    static final List<Versionsnamn> VERSIONSNAMN = List.of(
            new Versionsnamn("MG ZS EV", 65, 80, "MG ZS EV Long Range"));

    static CarSpec medVersionsnamn(CarSpec c, java.util.Set<String> allaNamn) {
        for (Versionsnamn v : VERSIONSNAMN) {
            if (v.namn().equals(c.name()) && c.batteryKwh() >= v.minKwh() && c.batteryKwh() <= v.maxKwh()
                    && !allaNamn.contains(v.nyttNamn())) {
                return new CarSpec(v.nyttNamn(), c.maxAcKw(), c.maxDcKw(), c.connectors(), c.batteryKwh(), c.rangeKm(), c.priceKr());
            }
        }
        return c;
    }

    private CarSpec toCarSpec(EvSpecEntity e) {
        String name = e.getCarName() != null ? e.getCarName() : "";
        double dcKw = e.getMaxDcKw() != null ? e.getMaxDcKw() : 0.0;
        List<String> connectors;
        if (dcKw > 0) {
            boolean chademo = name.toLowerCase().contains("leaf") || name.toLowerCase().contains("chademo");
            connectors = chademo ? List.of("type2", "chademo") : List.of("type2", "ccs");
        } else {
            connectors = List.of("type2");
        }
        return new CarSpec(
            name,
            e.getMaxAcKw()   != null ? e.getMaxAcKw()   : 0.0,
            dcKw,
            connectors,
            e.getBatteryKwh() != null ? e.getBatteryKwh() : 0.0,
            e.getRangeKm()   != null ? e.getRangeKm()   : 0,
            e.getPriceKr()   != null ? e.getPriceKr()   : 0
        );
    }
}
