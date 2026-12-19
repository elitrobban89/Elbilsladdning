package se.elitrobban.elbilsladdning.service;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import se.elitrobban.elbilsladdning.model.RoadRoute;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

/**
 * Körvägen från OSRM mot en lokal stubbserver, och uppskattningen när den inte svarar.
 *
 * @author Robert Andersson Kopler
 */
class RoadRouteServiceTest {

    private HttpServer server;
    private volatile int status = 200;
    private volatile String body = "";
    private volatile String path;

    @BeforeEach
    void setUp() throws Exception {
        server = HttpServer.create(new InetSocketAddress(0), 0);
        server.createContext("/", ex -> {
            path = ex.getRequestURI().getPath();
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().set("Content-Type", "application/json");
            ex.sendResponseHeaders(status, b.length);
            try (var os = ex.getResponseBody()) { os.write(b); }
        });
        server.start();
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    private RoadRoute rutt() {
        return new RoadRouteService("http://127.0.0.1:" + server.getAddress().getPort())
                .route(59.0, 18.0, 58.0, 15.0);
    }

    @Test
    void vagensLangdOchPunkterKommerFranOsrm() {
        // Heltal i svaret (18) ska inte fälla tolkningen
        body = """
                {"code":"Ok","routes":[{"distance":250000.5,"duration":9000,
                 "geometry":{"type":"LineString","coordinates":[[18,59],[17.5,58.2],[15.0,58.0]]}}]}""";
        RoadRoute r = rutt();
        assertThat(r.totalKm()).isCloseTo(250.0, within(0.01));
        assertThat(r.pointAt(0)).containsExactly(59.0, 18.0);
        assertThat(r.nearest(58.21, 17.5).alongKm()).isBetween(60.0, 130.0);
        assertThat(path).isEqualTo("/route/v1/driving/18.000000,59.000000;15.000000,58.000000");
    }

    @Test
    void felFranOsrmGerUppskattadVagstrackaInteFagelvagen() {
        status = 500;
        double fagelvag = RoadRoute.haversine(59.0, 18.0, 58.0, 15.0);
        assertThat(rutt().totalKm()).isCloseTo(fagelvag * 1.25, within(0.1));
    }

    @Test
    void svarUtanRuttGerOcksaUppskattning() {
        body = "{\"code\":\"NoRoute\",\"routes\":[]}";
        assertThat(rutt().totalKm()).isGreaterThan(200);
    }
}
