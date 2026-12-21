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
            StationDto dto = parse(s, car, allowed);
            if (dto != null && !borttagen(dto)) result.add(dto);
        }
        return result;
    }

    /**
     * Laddare som finns kvar i OpenChargeMap men är borta på riktigt. OCM uppdateras av användare
     * och en riven laddare kan stå kvar i åratal; appen föreslog den som billigast (2026-12-21).
     * Varje rad: en bit av namnet och en bit av adressen eller namnet som anger orten, båda i
     * gemener. Rapportera också till openchargemap.org, så att den försvinner för alla.
     */
    static final List<String[]> BORTTAGNA = List.<String[]>of(
            new String[]{"borgmästaregatan", "kungsbacka"}   // ombyggt, laddarna borta (Robert, 2026-12-21)
    );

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

            String name    = str(addr, "Title", "Okänd");
            String street  = str(addr, "AddressLine1", "");
            String town    = str(addr, "Town", "");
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

            return new StationDto(name, address, dist, stLat, stLon, maxEffKw, bestStationKw, connLabel, op, cost, null, ocmConnCount, ocmId);
        } catch (Exception e) {
            return null;
        }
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
