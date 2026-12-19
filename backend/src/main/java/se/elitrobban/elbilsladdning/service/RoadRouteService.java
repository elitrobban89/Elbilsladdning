package se.elitrobban.elbilsladdning.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import se.elitrobban.elbilsladdning.model.RoadRoute;

import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Hämtar den verkliga körvägen från OSRM, samma tjänst som ritar vägen på appens karta.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class RoadRouteService {

    private static final Logger log = LoggerFactory.getLogger(RoadRouteService.class);

    /**
     * Så mycket längre än fågelvägen är vägen ungefär. Stockholm–Göteborg, –Malmö och –Umeå
     * ligger på 1,18–1,25; det högsta används, för en för kort sträcka är det farliga felet.
     */
    static final double ROAD_FACTOR = 1.25;

    private final RestClient http = HttpTimeouts.restClient();
    private final String osrmUrl;

    public RoadRouteService(@Value("${osrm.url:https://router.project-osrm.org}") String osrmUrl) {
        this.osrmUrl = osrmUrl;
    }

    /** Körvägen, eller en uppskattad rak linje när OSRM inte svarar. */
    public RoadRoute route(double startLat, double startLon, double endLat, double endLon) {
        try {
            RoadRoute road = fetch(startLat, startLon, endLat, endLon);
            if (road != null) return road;
            log.warn("OSRM gav ingen väg, sträckan uppskattas");
        } catch (Exception e) {
            log.warn("OSRM svarade inte, sträckan uppskattas: {}", e.getClass().getSimpleName());
        }
        double km = RoadRoute.haversine(startLat, startLon, endLat, endLon) * ROAD_FACTOR;
        return RoadRoute.straight(startLat, startLon, endLat, endLon, km);
    }

    @SuppressWarnings("unchecked")
    private RoadRoute fetch(double startLat, double startLon, double endLat, double endLon) {
        // Locale.ROOT: svensk decimal hade gett "18,07,59,33"
        String url = String.format(Locale.ROOT,
                "%s/route/v1/driving/%.6f,%.6f;%.6f,%.6f?geometries=geojson&overview=full",
                osrmUrl, startLon, startLat, endLon, endLat);
        Map<String, Object> body = http.get().uri(url).retrieve().body(Map.class);
        if (body == null || !(body.get("routes") instanceof List<?> routes) || routes.isEmpty()) return null;

        var route = (Map<String, Object>) routes.get(0);
        double km = ((Number) route.get("distance")).doubleValue() / 1000;
        var coords = (List<List<Number>>) ((Map<String, Object>) route.get("geometry")).get("coordinates");
        if (coords.size() < 2 || km <= 0) return null;

        double[][] points = new double[coords.size()][];
        for (int i = 0; i < points.length; i++) {
            List<Number> c = coords.get(i);   // GeoJSON: [lon, lat]
            points[i] = new double[]{c.get(1).doubleValue(), c.get(0).doubleValue()};
        }
        return RoadRoute.of(points, km);
    }
}
