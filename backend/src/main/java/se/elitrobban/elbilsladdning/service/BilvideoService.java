package se.elitrobban.elbilsladdning.service;

import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.parser.Parser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import se.elitrobban.elbilsladdning.model.BilvideoSnapshot;
import se.elitrobban.elbilsladdning.repository.BilvideoRepository;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Videokortet i karusellen: Alriks Bilars senaste videor plus ett par handplockade.
 *
 * <p>Flödet är kanalens öppna Atom-flöde, samma väg som {@link VroomTopCarsService} läser
 * Studio Esse — ingen API-nyckel, ingen kvot. Det bär de 15 senaste posterna, och ungefär
 * hälften är shorts (2026-10-30: 7 av 15). De sorteras bort: en 40 sekunders klipp med
 * "#shorts" i titeln är reklam för en video, inte en video att lägga tid på.
 *
 * <p><b>Utvalda videor ligger i koden, inte i flödet.</b> Användaren ville ha med ett
 * familjeelbilstest från 2026-08-31 som för länge sedan fallit ur de 15 senaste, och ett
 * avsnitt av TrafikMagasinet som ligger på en helt annan kanal. Ett flöde kan inte ge någon
 * av dem, så de står i {@link #UTVALDA} med titel och datum utskrivna — och visas efter de
 * senaste, märkta som utvalda, så att det nya alltid kommer först.
 *
 * <p><b>Månadens försäljningsvideor kommer av sig själva (2026-11-10).</b> Studio Esse går
 * igenom elbilsförsäljningen varje månad, med Vroom som källa. Förut lades de in för hand i
 * {@link #UTVALDA}, och oktobers hamnade där först sedan användaren frågat efter dem. Nu läses
 * Studio Esses flöde också, och de videor vars titel handlar om försäljningen
 * ({@link #FORSALJNING}) visas efter Alriks senaste, högst {@link #ANTAL_FORSALJNING} och inte
 * äldre än {@link #FORSALJNING_MAX_DAGAR} dagar.
 *
 * <p>Fail-soft precis som Vroom-korten: ett misslyckande cachas aldrig, senaste lyckade
 * listan sparas i databasen och visas när flödet inte svarar. Försäljningsflödet har ingen
 * egen reserv: svarar det inte visas kortet utan försäljningsvideorna.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class BilvideoService {

    private static final Logger log = LoggerFactory.getLogger(BilvideoService.class);

    /** Alriks Bilars kanalflöde. Kanal-id:t är stabilt; @-namnet kan bytas när som helst. */
    @Value("${bilvideor.rss.url:https://www.youtube.com/feeds/videos.xml?channel_id=UCU-4UJDGqQWK5Iv4wXDlzGQ}")
    private String rssUrl;

    /** Studio Esses kanalflöde, samma som {@link VroomTopCarsService} läser topplistan ur. */
    @Value("${bilvideor.forsaljning.rss.url:https://www.youtube.com/feeds/videos.xml?channel_id=UCYYC16tUQxICZIfqrbfjPfw}")
    private String forsaljningRssUrl;

    static final String KANAL = "Alriks Bilar";
    static final String KANAL_LANK = "https://www.youtube.com/@alriksbilar";
    static final String FORSALJNING_KANAL = "Studio Esse";

    /** Så många av de senaste videorna visas. Fler blir en karusell man aldrig bläddrar igenom. */
    static final int ANTAL_SENASTE = 5;

    /**
     * Bara den senaste försäljningsvideon. Med två stod oktobers ("Nu får Volvo lugna ner sig")
     * kvar bredvid novembers i december — användaren tyckte med rätta att den var för gammal.
     */
    static final int ANTAL_FORSALJNING = 1;

    /**
     * Studio Esses senaste vanliga videor (2026-12-13): han gör mer än försäljningssiffror —
     * elpriset, V2H, elsystemet — och de nya ska synas, inte bara månadsgenomgången.
     */
    static final int ANTAL_ESSE_SENASTE = 3;
    /** Äldre än så är inte "senaste", även om kanalen varit tyst ett tag. */
    static final int ESSE_MAX_DAGAR = 30;

    /** En försäljningsvideo är inaktuell när nästa månads siffror kommit, alltså efter ~en månad. */
    static final int FORSALJNING_MAX_DAGAR = 40;

    /**
     * Titlar som handlar om försäljningen. Avsiktligt snävt: "Sveriges mest sålda pickup blir
     * elektrifierad" är en provkörning, inte statistik, så ordet "sålda" ensamt räcker inte.
     * Träffar (2026-10/11): "elbilsförsäljningen oktober 2026", "Alla bilar sålda i Sverige
     * Q3 2026", "Över hälften av alla nya bilar i Sverige är nu elbilar".
     *
     * <p><b>"Mest sålda elbilarna i november 2026" (2026-12-04)</b> missades: novembervideon bytte
     * rubrik igen och innehöll inget av orden ovan. "Mest sålda" räknas därför — men bara med
     * månad och år efter, så att pickup-provkörningen fortfarande hålls ute.
     */
    static final Pattern FORSALJNING = Pattern.compile(
            "försäljningen|bilar sålda|nyregistrer|bilmarknaden|alla nya bilar|\\bQ[1-4] 20\\d{2}\\b"
            + "|mest sålda \\p{L}+ i (?:januari|februari|mars|april|maj|juni|juli|augusti|september"
            + "|oktober|november|december) 20\\d{2}",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    private static final Duration CACHE_TTL = Duration.ofHours(6);
    static final Duration RESERV_TTL = Duration.ofMinutes(30);

    private static final ZoneId SVERIGE = ZoneId.of("Europe/Stockholm");

    private static final String USER_AGENT =
            "Mozilla/5.0 (compatible; ElbilsladdningBot/1.0; +https://elbilsladdning.onrender.com)";

    /** YouTubes video-id: elva tecken. Allt annat är inte en video vi kan bygga en länk av. */
    private static final Pattern VIDEO_ID = Pattern.compile("[A-Za-z0-9_-]{11}");

    /**
     * @param id     YouTubes video-id; frontenden bygger miniatyren av det
     * @param titel  videons titel, som kanalen skrev den
     * @param kanal  kanalens namn — utvalda videor kan komma från andra kanaler än Alriks
     * @param datum  publiceringsdag i svensk tid, "2026-10-29"
     * @param utvald handplockad, inte ur flödet
     * @param forsaljning månadens försäljningsvideo ur Studio Esses flöde
     */
    public record Video(String id, String titel, String kanal, String datum, boolean utvald, boolean forsaljning) {
        /** Utan försäljningsflaggan, som alla videor hade före 2026-11-10 (och den sparade reserven). */
        public Video(String id, String titel, String kanal, String datum, boolean utvald) {
            this(id, titel, kanal, datum, utvald, false);
        }
        public String lank() { return "https://www.youtube.com/watch?v=" + id; }
    }

    /** @param videor Alriks och Studio Esses senaste nyast först, sist de utvalda */
    public record Videolista(String kanal, String kanalLank, List<Video> videor) {}

    /**
     * Handplockade videor (2026-10-30, på användarens begäran). Visas sist. Står en av dem
     * redan bland de senaste visas den bara där. Försäljningsvideor hör inte hemma här, de
     * kommer av sig själva ur Studio Esses flöde.
     */
    static final List<Video> UTVALDA = List.of(
            new Video("z1AENQtVddg", "Test: BÄSTA FAMILJE-ELBILEN? Uppdaterad version med ny ekonomirond.",
                    "Alriks Bilar", "2026-08-31", true),
            new Video("G4SfUar-MVw", "Allt fler upptäcker fördelarna med elbilar! Perstad Presenterar: TrafikMagasinet, BilTV med Perstad",
                    "TrafikMagasinet BilTV med Perstad", "2026-10-27", true));

    private final HttpClient http = HttpClient.newBuilder()
            .followRedirects(HttpClient.Redirect.NORMAL)
            .connectTimeout(Duration.ofSeconds(10))
            .build();

    private final BilvideoRepository reserv;
    /**
     * Reserven i databasen kan vara sparad före fältet {@code forsaljning} fanns (2026-11-10).
     * Jackson 3 vägrar då som standard läsa in den saknade boolean:en, och hela reserven hade
     * tappats tyst. Ett saknat fält ska bli false.
     */
    private final ObjectMapper json = JsonMapper.builder()
            .disable(DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES)
            .build();

    private volatile List<Video> cache;
    private volatile long cachadVid;
    private volatile List<Video> forsaljningCache;
    private volatile long forsaljningCachadVid;

    public BilvideoService(BilvideoRepository reserv) {
        this.reserv = reserv;
    }

    /**
     * Alriks senaste, Studio Esses senaste och hans senaste försäljningsvideo, sorterade på datum
     * med nyast först, och sist de utvalda. Flödena läses om när cachen åldrats.
     */
    public Videolista senaste() {
        List<Video> forst = new ArrayList<>(senasteUrFlodet());
        for (Video v : forsaljningsvideor()) {
            if (forst.stream().noneMatch(s -> s.id().equals(v.id()))) forst.add(v);
        }
        // Datumet är ISO (åååå-mm-dd), så strängordningen är datumordningen. Sorteringen är
        // stabil: samma dag behåller flödets ordning.
        forst.sort(java.util.Comparator.comparing(Video::datum).reversed());
        return new Videolista(KANAL, KANAL_LANK, medUtvalda(forst));
    }

    private List<Video> forsaljningsvideor() {
        List<Video> cachad = forsaljningCache;
        if (cachad != null && System.currentTimeMillis() - forsaljningCachadVid < CACHE_TTL.toMillis()) return cachad;
        try {
            String xml = hamtaForsaljning();
            LocalDate idag = LocalDate.now(SVERIGE);
            List<Video> fardig = new ArrayList<>(parseForsaljning(xml, idag));
            fardig.addAll(parseEsseSenaste(xml, idag));
            forsaljningCache = fardig;
            forsaljningCachadVid = System.currentTimeMillis();
            return fardig;
        } catch (Exception e) {
            log.warn("Kunde inte hämta Studio Esses kanalflöde: {}", e.toString());
            return cachad != null ? cachad : List.of();
        }
    }

    private List<Video> senasteUrFlodet() {
        List<Video> cachad = cache;
        if (cachad != null && System.currentTimeMillis() - cachadVid < CACHE_TTL.toMillis()) return cachad;
        try {
            List<Video> fardig = parse(hamta());
            if (!fardig.isEmpty()) {
                cache = fardig;
                cachadVid = System.currentTimeMillis();
                if (!fardig.equals(cachad)) spara(fardig);
                return fardig;
            }
            log.warn("Alriks Bilars kanalflöde gav inga videor utöver shorts");
        } catch (Exception e) {
            log.warn("Kunde inte hämta Alriks Bilars kanalflöde: {}", e.toString());
        }
        if (cachad != null) return cachad;
        List<Video> sparad = lasSparad();
        if (sparad == null) return List.of();
        // Reserven cachas, men kort: annars provas flödet på varje anrop medan det är nere.
        cache = sparad;
        cachadVid = System.currentTimeMillis() - CACHE_TTL.toMillis() + RESERV_TTL.toMillis();
        return sparad;
    }

    static List<Video> medUtvalda(List<Video> senaste) {
        List<Video> ut = new ArrayList<>(senaste);
        for (Video v : UTVALDA) {
            if (senaste.stream().noneMatch(s -> s.id().equals(v.id()))) ut.add(v);
        }
        return List.copyOf(ut);
    }

    private void spara(List<Video> videor) {
        try {
            reserv.save(new BilvideoSnapshot(json.writeValueAsString(videor), Instant.now()));
        } catch (Exception e) {
            log.warn("Kunde inte spara videolistan som reserv: {}", e.toString());
        }
    }

    private List<Video> lasSparad() {
        try {
            return reserv.findById(BilvideoSnapshot.ENDA_ID)
                    .map(rad -> {
                        log.info("Visar videolistan sparad {} — kanalflödet svarar inte", rad.getSparadVid());
                        return List.of(json.readValue(rad.getJson(), Video[].class));
                    })
                    .orElse(null);
        } catch (Exception e) {
            log.warn("Kunde inte läsa den sparade videolistan: {}", e.toString());
            return null;
        }
    }

    String hamta() throws Exception {
        return hamtaFlode(rssUrl);
    }

    String hamtaForsaljning() throws Exception {
        return hamtaFlode(forsaljningRssUrl);
    }

    private String hamtaFlode(String url) throws Exception {
        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(url))
                .header("User-Agent", USER_AGENT)
                .header("Accept", "application/atom+xml, application/xml")
                .timeout(Duration.ofSeconds(15))
                .GET()
                .build();
        HttpResponse<String> svar = http.send(req, HttpResponse.BodyHandlers.ofString());
        if (svar.statusCode() != 200) throw new IllegalStateException("HTTP " + svar.statusCode());
        return svar.body();
    }

    /**
     * Kanalflödet till de {@link #ANTAL_SENASTE} senaste vanliga videorna, nyast först.
     *
     * <p>En short känns igen på två sätt, och båda räcker: länken går till {@code /shorts/}
     * i stället för {@code /watch}, eller titeln bär {@code #shorts}. Länken är det säkra
     * tecknet — titeltaggen är kanalens egen vana och kan utebli.
     */
    static List<Video> parse(String xml) {
        return vanligaVideor(xml, KANAL).stream().limit(ANTAL_SENASTE).toList();
    }

    /**
     * Studio Esses flöde till månadens försäljningsvideor: titeln matchar {@link #FORSALJNING},
     * högst {@link #FORSALJNING_MAX_DAGAR} dagar gamla räknat från {@code idag}, nyast först,
     * högst {@link #ANTAL_FORSALJNING}.
     */
    static List<Video> parseForsaljning(String xml, LocalDate idag) {
        LocalDate grans = idag.minusDays(FORSALJNING_MAX_DAGAR);
        return vanligaVideor(xml, FORSALJNING_KANAL).stream()
                .filter(v -> FORSALJNING.matcher(v.titel()).find())
                .filter(v -> !LocalDate.parse(v.datum()).isBefore(grans))
                .limit(ANTAL_FORSALJNING)
                .map(v -> new Video(v.id(), v.titel(), v.kanal(), v.datum(), false, true))
                .toList();
    }

    /**
     * Studio Esses {@link #ANTAL_ESSE_SENASTE} senaste vanliga videor som INTE är
     * försäljningsvideor (den senaste av dem kommer via {@link #parseForsaljning}), högst
     * {@link #ESSE_MAX_DAGAR} dagar gamla, nyast först.
     */
    static List<Video> parseEsseSenaste(String xml, LocalDate idag) {
        LocalDate grans = idag.minusDays(ESSE_MAX_DAGAR);
        return vanligaVideor(xml, FORSALJNING_KANAL).stream()
                .filter(v -> !FORSALJNING.matcher(v.titel()).find())
                .filter(v -> !LocalDate.parse(v.datum()).isBefore(grans))
                .limit(ANTAL_ESSE_SENASTE)
                .toList();
    }

    /** Flödets alla vanliga videor (inga shorts) i flödets ordning, nyast först. */
    private static List<Video> vanligaVideor(String xml, String kanal) {
        Document doc = Jsoup.parse(xml, "", Parser.xmlParser());
        List<Video> ut = new ArrayList<>();
        for (Element entry : doc.select("entry")) {
            Element idEl = entry.selectFirst("yt|videoId");
            Element titelEl = entry.selectFirst("title");
            Element publicerad = entry.selectFirst("published");
            Element lank = entry.selectFirst("link[rel=alternate]");
            if (idEl == null || titelEl == null || publicerad == null) continue;

            String id = idEl.text().trim();
            String titel = titelEl.text().trim();
            if (!VIDEO_ID.matcher(id).matches() || titel.isEmpty()) continue;
            if (lank != null && lank.attr("href").contains("/shorts/")) continue;
            if (titel.toLowerCase().contains("#shorts")) continue;

            String datum;
            try {
                datum = OffsetDateTime.parse(publicerad.text().trim())
                        .atZoneSameInstant(SVERIGE).toLocalDate().toString();
            } catch (Exception e) {
                continue;
            }
            ut.add(new Video(id, titel, kanal, datum, false));
        }
        return ut;
    }
}
