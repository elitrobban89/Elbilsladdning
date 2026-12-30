package se.elitrobban.elbilsladdning.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.StationDto;

import java.util.*;

/** @author Robert Andersson Kopler */
@Service
public class OcmService {

    private static final String OCM_URL = "https://api.openchargemap.io/v3/poi/";
    private static final Map<String, int[]> OCM_IDS = Map.of(
            "type2",   new int[]{25, 1036},
            "ccs",     new int[]{33},
            "chademo", new int[]{2}
    );

    @Value("${ocm.api.key}")
    private String apiKey;

    private final RestClient http = HttpTimeouts.restClient();
    private final ValutaKurser valuta;

    public OcmService(ValutaKurser valuta) {
        this.valuta = valuta;
    }

    public List<StationDto> findNearby(double lat, double lon, CarSpec car) {
        return findNearby(lat, lon, car, 15);
    }

    /** Samma sökning med egen radie — ruttplaneringen vidgar den när ett stopp hamnar i glesbygd. */
    public List<StationDto> findNearby(double lat, double lon, CarSpec car, int radiusKm) {
        return search(lat, lon, car, radiusKm, "");
    }

    /**
     * Bara snabbladdare inom 15 km. Den vanliga sökningen får de 15 närmaste laddarna, och mitt i en
     * stad är alla 15 ofta AC: i centrala Göteborg (2026-12-20) sa appen att ingen snabbladdare fanns.
     */
    public List<StationDto> findNearbyDc(double lat, double lon, CarSpec car) {
        return search(lat, lon, car, 15, "&connectiontypeid=" + OCM_IDS.get("ccs")[0] + "," + OCM_IDS.get("chademo")[0]);
    }

    private List<StationDto> search(double lat, double lon, CarSpec car, int radiusKm, String filter) {
        String url = OCM_URL +
                "?output=json&latitude=" + lat + "&longitude=" + lon +
                "&distance=" + radiusKm + "&distanceunit=KM&maxresults=15" +
                filter + "&compact=false&verbose=false&key=" + apiKey;

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> raw = http.get()
                .uri(url)
                .retrieve()
                .body(List.class);

        if (raw == null) return List.of();

        Set<Integer> allowed = new HashSet<>();
        for (String t : car.connectors())
            for (int id : OCM_IDS.getOrDefault(t, new int[]{}))
                allowed.add(id);

        List<StationDto> result = new ArrayList<>();
        for (Object item : raw) {
            @SuppressWarnings("unchecked")
            var s = (Map<String, Object>) item;
            StationDto dto = medNyAgare(parse(s, car, allowed), car);
            if (dto != null && !borttagen(dto)) result.add(dto);
        }
        laggTillSaknade(result, lat, lon, radiusKm, car);
        if (filter.isEmpty()) laggTillSaknadeAc(result, lat, lon, car);
        return result;
    }

    /**
     * Snabbladdare som finns men saknas i OpenChargeMap. Kungsbacka Supercharger (Tesla, öppen för
     * alla elbilar) står i OCM bara som fyra 11 kW-uttag på samma adress, inlästa från NOBIL, så
     * appen visste inte att det fanns 250 kW där (2026-12-21). Läggs till när de ligger inom
     * sökradien och bilen har CCS. Kommer stationen med i OCM sedan läggs den inte till två gånger.
     * Rapportera till openchargemap.org, så att den kommer med för alla.
     */
    record Saknad(String namn, String adress, double lat, double lon, double kw, String operator, int uttag) {}

    static final List<Saknad> SAKNADE = List.of(
            new Saknad("Kungsbacka Supercharger", "Hantverksgatan 27, Kungsbacka", 57.48016, 12.08078, 250, "Tesla", 18)
    );

    static void laggTillSaknade(List<StationDto> result, double lat, double lon, int radiusKm, CarSpec car) {
        if (car == null || car.connectors() == null || !car.connectors().contains("ccs")) return;
        for (Saknad m : SAKNADE) {
            double avst = NobilService.distanceKm(lat, lon, m.lat(), m.lon());
            if (avst > radiusKm) continue;
            boolean finns = result.stream().anyMatch(r -> r.connectorType() != null && r.connectorType().contains("DC")
                    && NobilService.distanceKm(r.lat(), r.lon(), m.lat(), m.lon()) < 0.3);
            if (finns) continue;
            result.add(new StationDto(m.namn(), m.adress(), avst, m.lat(), m.lon(),
                    Math.min(m.kw(), car.maxKwForType("ccs")), m.kw(), "CCS Combo 2 (DC)", m.operator(), "", null, m.uttag(), null));
        }
    }

    /**
     * Vanliga laddare (Type 2) som saknas i OpenChargeMap. Kungsbacka Badhuset: ChargeNode, 22 kW, 5,23 kr/kWh
     * (Robert, 2026-12-25), läge och antal uttag ur OpenStreetMap. Bara inom 5 km: sökningen ger de 15 närmaste,
     * och en vanlig stolpe längre bort ska inte tränga sig in bland dem. Namnet är nyckeln till platspriset.
     */
    static final List<Saknad> SAKNADE_AC = List.of(
            new Saknad("Kungsbacka Badhuset", "Gymnasiegatan, Kungsbacka", 57.4801171, 12.0784452, 22, "ChargeNode", 4)
    );
    static final double SAKNAD_AC_RADIE_KM = 5;

    static void laggTillSaknadeAc(List<StationDto> result, double lat, double lon, CarSpec car) {
        if (car == null || car.connectors() == null || !car.connectors().contains("type2")) return;
        for (Saknad m : SAKNADE_AC) {
            double avst = NobilService.distanceKm(lat, lon, m.lat(), m.lon());
            if (avst > SAKNAD_AC_RADIE_KM) continue;
            boolean finns = result.stream().anyMatch(r -> r.connectorType() != null && !r.connectorType().contains("DC")
                    && NobilService.distanceKm(r.lat(), r.lon(), m.lat(), m.lon()) < 0.1);
            if (finns) continue;
            result.add(new StationDto(m.namn(), m.adress(), avst, m.lat(), m.lon(),
                    Math.min(m.kw(), car.maxAcKw()), m.kw(), "Type 2 (AC)", m.operator(), "", null, m.uttag(), null));
        }
    }

    /**
     * Laddare som finns kvar i OpenChargeMap men är borta på riktigt. OCM uppdateras av användare
     * och en riven laddare kan stå kvar i åratal; appen föreslog den som billigast (2026-12-21).
     * Varje rad: en bit av namnet och en bit av adressen eller namnet som anger orten, båda i
     * gemener. Rapportera också till openchargemap.org, så att den försvinner för alla.
     */
    static final List<String[]> BORTTAGNA = List.<String[]>of(
            new String[]{"borgmästaregatan", "kungsbacka"},  // ombyggt, laddarna borta (Robert, 2026-12-21)
            new String[]{"storgatan - e.on", "kungsbacka"}   // ingen 50 kW där, Qwellos 22 kW står i NY_AGARE (Robert, 2026-12-22)
    );

    /**
     * Laddare där OpenChargeMap har fel ägare, adress eller effekt: OCM-id till rätt uppgifter. kW och antal 0 = behåll OCM:s.
     * Kungsbacka kommun sålde sina 50 laddare till ChargeNode och Qwello den 1 september 2026.
     * Namnet är också nyckeln till platspriset i CarAdvice platspriser.json.
     */
    record NyAgare(String namn, String adress, String operator, double acKw, int antal) {}

    static final Map<String, NyAgare> NY_AGARE = Map.of(
            "283893", new NyAgare("Kungsbacka Storgatan - Qwello", "Storgatan, Kungsbacka", "Qwello", 0, 0),   // 22 kW (Robert, 2026-12-22)
            "242294", new NyAgare("Kungsmässan", "Varlagård 2, Kungsbacka", "ChargeNode", 22, 21)   // stod som 3 st 11 kW på Borgmästaregatan 5 (Robert, 2026-12-22)
    );

    static StationDto medNyAgare(StationDto s, CarSpec car) {
        NyAgare n = s == null || s.ocmId() == null ? null : NY_AGARE.get(s.ocmId());
        if (n == null) return s;
        double effKw = n.acKw() > 0 ? Math.min(n.acKw(), car.maxAcKw()) : s.maxEffKw();
        return new StationDto(n.namn(), n.adress(), s.distanceKm(), s.lat(), s.lon(), effKw, n.acKw() > 0 ? n.acKw() : s.stationKw(),
                s.connectorType(), n.operator(), s.usageCost(), s.chargepricePerKwh(), n.antal() > 0 ? n.antal() : s.connectorCount(), s.ocmId(), s.country());
    }

    static boolean borttagen(StationDto s) {
        String namn = s.name() == null ? "" : s.name().toLowerCase();
        String allt = namn + " " + (s.address() == null ? "" : s.address().toLowerCase());
        for (String[] b : BORTTAGNA)
            if (namn.contains(b[0]) && allt.contains(b[1])) return true;
        return false;
    }

    @SuppressWarnings("unchecked")
    private StationDto parse(Map<String, Object> s, CarSpec car, Set<Integer> allowed) {
        try {
            var addr = (Map<String, Object>) s.get("AddressInfo");
            if (addr == null) return null;

            String name    = utanNull(str(addr, "Title", ""));
            if (name.isEmpty()) name = "Okänd";
            String street  = utanNull(str(addr, "AddressLine1", ""));
            String town    = utanNull(str(addr, "Town", ""));
            String address = (street + (town.isBlank() ? "" : ", " + town)).strip();
            double dist    = dbl(addr, "Distance");
            double stLat   = dbl(addr, "Latitude");
            double stLon   = dbl(addr, "Longitude");
            String cost    = str(s, "UsageCost", "");
            var    opInfo  = (Map<String, Object>) s.get("OperatorInfo");
            String op      = opInfo != null ? str(opInfo, "Title", "") : "";
            Object idRaw   = s.get("ID");
            String ocmId   = idRaw != null ? idRaw.toString() : null;

            var connsRaw = (List<Object>) s.get("Connections");
            if (connsRaw == null) return null;

            double maxEffKw = 0, bestStationKw = 0;
            String bestType = "";
            int ocmConnCount = 0;

            for (Object connObj : connsRaw) {
                var conn   = (Map<String, Object>) connObj;
                int typeId = (int) lng(conn, "ConnectionTypeID");
                double kw  = dbl(conn, "PowerKW");

                Object qty = conn.get("Quantity");
                int q = qty instanceof Integer i ? i : qty instanceof Long lv ? lv.intValue() : 1;
                ocmConnCount += q;

                if (!allowed.contains(typeId) || kw <= 0) continue;

                String ctype = OCM_IDS.entrySet().stream()
                        .filter(e -> { for (int id : e.getValue()) if (id == typeId) return true; return false; })
                        .map(Map.Entry::getKey).findFirst().orElse("?");

                double effKw = Math.min(kw, car.maxKwForType(ctype));
                if (effKw > maxEffKw) { maxEffKw = effKw; bestStationKw = kw; bestType = ctype; }
            }

            if (maxEffKw == 0) return null;

            Object nop = s.get("NumberOfPoints");
            if (nop instanceof Integer n && n > ocmConnCount) ocmConnCount = n;
            else if (nop instanceof Long lv && lv > ocmConnCount) ocmConnCount = lv.intValue();

            String connLabel = switch (bestType) {
                case "type2"   -> "Type 2 (AC)";
                case "ccs"     -> "CCS Combo 2 (DC)";
                case "chademo" -> "CHAdeMO (DC)";
                default        -> bestType;
            };

            StationDto dto = new StationDto(name, address, dist, stLat, stLon, maxEffKw, bestStationKw, connLabel, op,
                    cost, null, ocmConnCount, ocmId, landskod(addr));
            return dto.abroad() ? dto.withUsageCost(UtlandsPris.tillKr(cost, dto.country(), valuta.kurser())) : dto;
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Tar bort ordet "null" ur namn och adress. Open Charge Map har platser där ett tomt fält har följt med
     * som text: "Nordstans P-Hus null" i Göteborg (2026-12-25).
     */
    static String utanNull(String s) {
        return s.replaceAll("(?i)(?<![\\p{L}\\p{N}])null(?![\\p{L}\\p{N}])", " ")
                .replaceAll("\\s+", " ").replaceAll("^[\\s,]+|[\\s,]+$", "");
    }

    /** Landet ur adressen ("NO"), eller null. */
    static String landskod(Map<String, Object> addr) {
        return addr.get("Country") instanceof Map<?, ?> land && land.get("ISOCode") instanceof String kod && !kod.isBlank()
                ? kod.toUpperCase(Locale.ROOT) : null;
    }

    private String str(Map<String, Object> m, String k, String def) {
        Object v = m.get(k); return v instanceof String s ? s : def;
    }
    private double dbl(Map<String, Object> m, String k) {
        Object v = m.get(k);
        if (v instanceof Double d) return d;
        if (v instanceof Integer i) return i;
        if (v instanceof Long l) return l;
        return 0.0;
    }
    private long lng(Map<String, Object> m, String k) {
        Object v = m.get(k);
        if (v instanceof Integer i) return i;
        if (v instanceof Long l) return l;
        if (v instanceof Double d) return d.longValue();
        return -1L;
    }
}
