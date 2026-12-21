package se.elitrobban.elbilsladdning.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * CarAdvice expertinsikter som liknar frågan, till chattens prompt.
 *
 * <p>CarAdvice har ett vektorindex över sina drygt 2 000 bilexpertinsikter (pgvector i
 * Postgres, Voyage-embeddings) och lämnar ut träffar på {@code /api/vektor/sok}. Frågar någon
 * "tappar elbilen räckvidd i kyla?" hittas insikten om vinterräckvidd även när den inte innehåller
 * ett enda av frågans ord. Det är samma insikter som CarAdvice egen chatt använder, så de två
 * apparna svarar med samma underlag.
 *
 * <p>Allt är valfritt: svarar inte CarAdvice inom två sekunder blir blocket tomt och chatten
 * svarar som förut. Svaren sparas en kvart per fråga, så en följdfråga som upprepar samma rad
 * inte kostar ett nytt anrop.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class ExpertinsiktService {

    private static final Logger log = LoggerFactory.getLogger(ExpertinsiktService.class);
    static final int MAX_INSIKTER = 4;
    static final double MIN_LIKHET = 0.55;
    private static final long CACHE_MS = 15 * 60_000L;
    private static final int MAX_CACHE = 500;

    @Value("${caradvice.api.url:https://caradvice.onrender.com}")
    String caradviceUrl = "https://caradvice.onrender.com";

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    private final ObjectMapper json = new ObjectMapper();
    private final Map<String, Sparat> cache = new LinkedHashMap<>();

    private record Sparat(List<String> rader, long tid) {}

    /**
     * Promptblocket för de senaste användarraderna (senaste först), eller "" när inget liknar
     * frågan tillräckligt eller CarAdvice inte svarar. Sökningen görs på den senaste raden; en
     * kort följdfråga ("och i kyla då?") får raden före som sammanhang.
     */
    public String block(List<String> senasteForst) {
        return block(fraga(senasteForst));
    }

    static String fraga(List<String> senasteForst) {
        if (senasteForst == null || senasteForst.isEmpty()) return "";
        String sista = senasteForst.getFirst() == null ? "" : senasteForst.getFirst().strip();
        if (sista.length() < 30 && senasteForst.size() > 1 && senasteForst.get(1) != null) {
            return (senasteForst.get(1).strip() + " " + sista).strip();
        }
        return sista;
    }

    /** Promptblocket för frågan, eller "" när inget liknar den tillräckligt eller CarAdvice inte svarar. */
    public String block(String fraga) {
        List<String> rader = insikter(fraga);
        if (rader.isEmpty()) return "";
        StringBuilder sb = new StringBuilder("Bilexpertinsikter från CarAdvice som liknar frågan "
                + "(använd BARA om de faktiskt besvarar den; en insikt om en viss bil gäller bara den bilen):");
        for (String r : rader) sb.append("\n- ").append(r);
        return sb.toString();
    }

    List<String> insikter(String fraga) {
        if (fraga == null) return List.of();
        String q = fraga.strip();
        if (q.length() < 4) return List.of();
        if (q.length() > 300) q = q.substring(q.length() - 300); // de senaste raderna väger tyngst
        String nyckel = q.toLowerCase();
        long nu = System.currentTimeMillis();
        synchronized (cache) {
            Sparat s = cache.get(nyckel);
            if (s != null && nu - s.tid() < CACHE_MS) return s.rader();
        }
        List<String> rader = hamta(q);
        if (rader == null) return List.of(); // fel sparas inte: nästa fråga får försöka igen
        synchronized (cache) {
            if (cache.size() >= MAX_CACHE) cache.clear();
            cache.put(nyckel, new Sparat(rader, nu));
        }
        return rader;
    }

    /** Anropet till CarAdvice; null vid fel. Paketsynlig så att testerna kan byta ut den. */
    List<String> hamta(String q) {
        try {
            String url = caradviceUrl + "/api/vektor/sok?kalla=insikt&k=" + MAX_INSIKTER
                    + "&min=" + MIN_LIKHET + "&q=" + URLEncoder.encode(q, StandardCharsets.UTF_8);
            HttpRequest req = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(2)).GET().build();
            HttpResponse<String> svar = http.send(req, HttpResponse.BodyHandlers.ofString());
            if (svar.statusCode() != 200) {
                log.debug("CarAdvice vektorsökning svarade {}", svar.statusCode());
                return null;
            }
            return tolka(svar.body());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        } catch (Exception e) {
            log.debug("CarAdvice vektorsökning misslyckades: {}", e.getMessage());
            return null;
        }
    }

    List<String> tolka(String body) {
        JsonNode traffar = json.readTree(body).path("traffar");
        List<String> ut = new ArrayList<>();
        for (JsonNode t : traffar) {
            String text = t.path("text").asString("").strip();
            if (!text.isEmpty() && !ut.contains(text)) ut.add(text);
            if (ut.size() >= MAX_INSIKTER) break;
        }
        return ut;
    }
}
