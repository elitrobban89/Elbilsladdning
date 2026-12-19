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
import tools.jackson.databind.JsonNode;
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
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Pattern;

/**
 * Videoväggen i elbilsappen: de senaste klippen från svenska bilkanaler, upp till
 * {@value #ANTAL_TOTALT} åt gången.
 *
 * <p>Flödena är kanalernas öppna Atom-flöden, samma väg som {@link VroomTopCarsService} läser
 * Studio Esse — ingen API-nyckel, ingen kvot. Varje flöde bär de 15 senaste posterna.
 *
 * <p><b>Från två kanaler till alla (2026-12-19).</b> Förut visades fem videor från Alriks Bilar och
 * tre från Studio Esse. Användaren ville ha de senaste klippen från svenska bilkanaler, runt 50 åt
 * gången, så kanalerna står nu i {@link #KANALER} och läses parallellt. Autogefühl är med på
 * begäran fast den är tysk; den testar alla sorters bilar och filtreras därför på {@link #ELBIL}.
 *
 * <p><b>Nattrutinens urval.</b> CarAdvice nattrutin går igenom kanalerna varje natt och skriver i
 * {@code morgonfix/bilvideor.json} vilka videor som ska lyftas fram, med en egen textrad, och vilka
 * som ska döljas. Urvalet hämtas via {@code /api/bilvideo-urval}.
 *
 * <p>Fail-soft precis som Vroom-korten: svarar en kanal inte visas dess förra lista, ur minnet eller
 * ur databasen, och nytt försök görs efter {@link #RESERV_TTL} i stället för sex timmar.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class BilvideoService {

    private static final Logger log = LoggerFactory.getLogger(BilvideoService.class);

    /** CarAdvice bär nattrutinens urval, samma tjänst som {@link OperatorPriceService} läser priser ur. */
    @Value("${caradvice.api.url:https://caradvice.onrender.com}")
    private String caradviceUrl;

    static final int ANTAL_TOTALT = 50;
    static final int ANTAL_PER_KANAL = 10;
    /** Äldre än så är inte "senaste", även om kanalen varit tyst ett tag. */
    static final int MAX_DAGAR = 60;

    /**
     * @param namn       som det visas i appen; nattrutinens urval använder samma namn
     * @param id         kanal-id:t är stabilt, @-namnet kan bytas när som helst
     * @param lank       kanalens sida
     * @param antal      högst så många klipp, så att en flitig kanal inte fyller hela väggen
     * @param baraElbil  visa bara titlar som matchar {@link #ELBIL}
     * @param brus       text som kanalen hänger på varje titel, eller null
     */
    record Kanal(String namn, String id, String lank, int antal, boolean baraElbil, Pattern brus) {
        Kanal(String namn, String id, String lank) {
            this(namn, id, lank, ANTAL_PER_KANAL, false, null);
        }

        /** Titeln utan kanalens fasta tillägg. Är titeln bara tillägget behålls den. */
        String rensa(String titel) {
            if (brus == null) return titel;
            String ren = brus.matcher(titel).replaceAll("").trim();
            return ren.isEmpty() ? titel : ren;
        }
    }

    static final String KANAL = "Alriks Bilar";
    static final String KANAL_LANK = "https://www.youtube.com/@alriksbilar";
    static final String FORSALJNING_KANAL = "Studio Esse";
    static final String UTLANDSK_KANAL = "Autogefühl";

    static final List<Kanal> KANALER = List.of(
            new Kanal(KANAL, "UCU-4UJDGqQWK5Iv4wXDlzGQ", KANAL_LANK),
            new Kanal(FORSALJNING_KANAL, "UCYYC16tUQxICZIfqrbfjPfw", "https://www.youtube.com/@studioesse"),
            new Kanal("Elbilsmagasinet", "UC7jw9qD4gHVaAHjAsnU0xhQ", "https://www.youtube.com/@elbilsmagasinet"),
            new Kanal("BilTV med Perstad", "UCf0cWpYkLoBRToH_VhdqqdA", "https://www.youtube.com/@BilTVmedPerstad",
                    ANTAL_PER_KANAL, false, Pattern.compile(
                    "\\s*(?:Perstad Presenterar:?\\s*)?TrafikMagasinet[\\s\\d.]*,?\\s*BilTV med Perstad\\s*$",
                    Pattern.CASE_INSENSITIVE)),
            new Kanal("Blocket", "UCVi3FFFYXD9WeKbOayfkdxw", "https://www.youtube.com/@blocket",
                    ANTAL_PER_KANAL, false, Pattern.compile("\\s*\\|\\s*(?:Blocket Bilguiden|Joakim Dyredand)")),
            new Kanal("Allt om Elbil", "UCm0viYzkSpbIOIK0RnfVVIA", "https://www.youtube.com/@alltomelbil"),
            new Kanal("CarExplorers", "UCpRlYAYP1WvtTcbhrtZc9AQ", "https://www.youtube.com/@carexplorers"),
            new Kanal(UTLANDSK_KANAL, "UCG0__4AhnoCWRH7TPO0PQyg", "https://www.youtube.com/@autogefuehl",
                    5, true, null));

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

    /**
     * Autogefühls titlar som handlar om elbilar: rena elbilsmärken och modellnamn, eller ordet
     * självt. Ett "e-" framför räknas (e-tron, E-T16) men inte E-Class.
     */
    static final Pattern ELBIL = Pattern.compile(
            "\\b(?:B?EVs?|EV\\d|electric|Ioniq|Polestar|Tesla|Xpeng|Nio|Zeekr|Li Auto|BYD|Leapmotor|Lucid|Taycan"
            + "|i[3-7]|iX\\d?|e-(?!class|klasse)[a-z0-9]+)\\b|\\bID\\. ?\\p{L}|\\bID\\.?\\d",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    /** "Time to go EV?" stod i titeln på en laddhybrid (Volvo XC60 T8, 2026-11-27). */
    static final Pattern INTE_ELBIL = Pattern.compile("\\bPHEV\\b|hybrid", Pattern.CASE_INSENSITIVE);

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
     * @param text   nattrutinens rad under titeln om varför videon är vald, eller null
     */
    public record Video(String id, String titel, String kanal, String datum, boolean utvald, boolean forsaljning,
                        String text) {
        public Video(String id, String titel, String kanal, String datum, boolean utvald, boolean forsaljning) {
            this(id, titel, kanal, datum, utvald, forsaljning, null);
        }
        /** Utan försäljningsflaggan, som alla videor hade före 2026-11-10 (och den sparade reserven). */
        public Video(String id, String titel, String kanal, String datum, boolean utvald) {
            this(id, titel, kanal, datum, utvald, false);
        }
        public String lank() { return "https://www.youtube.com/watch?v=" + id; }
    }

    /** Nattrutinens urval ur CarAdvice: videor att lyfta fram, id:n att dölja och svenska titlar. */
    record Urval(List<Video> videor, Set<String> dolda, Map<String, String> titlar) {
        static final Urval TOMT = new Urval(List.of(), Set.of(), Map.of());
    }

    public record Kanallank(String namn, String lank) {}

    /** @param videor de senaste nyast först, sist de utvalda; högst {@link #ANTAL_TOTALT} */
    public record Videolista(String kanal, String kanalLank, List<Kanallank> kanaler, List<Video> videor) {}

    /**
     * Handplockade videor (2026-10-30, på användarens begäran). Visas sist. Står en av dem
     * redan bland de senaste visas den bara där. Försäljningsvideor hör inte hemma här, de
     * kommer av sig själva ur Studio Esses flöde.
     */
    static final List<Video> UTVALDA = List.of(
            new Video("z1AENQtVddg", "Test: BÄSTA FAMILJE-ELBILEN? Uppdaterad version med ny ekonomirond.",
                    "Alriks Bilar", "2026-08-31", true),
            new Video("G4SfUar-MVw", "Allt fler upptäcker fördelarna med elbilar!",
                    "BilTV med Perstad", "2026-10-27", true));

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

    /** Alla kanalers klipp före urvalet, i kanalordning. */
    private List<Video> cache;
    private Urval urval = Urval.TOMT;
    private long farskTill;

    public BilvideoService(BilvideoRepository reserv) {
        this.reserv = reserv;
    }

    /**
     * Kanalernas senaste och nattrutinens urval på datum med nyast först, och sist de handplockade
     * i {@link #UTVALDA}. Flödena läses om när cachen åldrats.
     */
    public Videolista senaste() {
        List<Video> alla;
        Urval valda;
        synchronized (this) {
            if (cache == null || System.currentTimeMillis() >= farskTill) uppdatera();
            alla = cache;
            valda = urval;
        }
        return new Videolista(KANAL, KANAL_LANK,
                KANALER.stream().map(k -> new Kanallank(k.namn(), k.lank())).toList(),
                sammanstall(alla, valda));
    }

    /**
     * Taket gäller bara kanalernas klipp: det nattrutinen lyft fram och de handplockade får alltid
     * plats, och det är de äldsta övriga som faller bort.
     */
    static List<Video> sammanstall(List<Video> alla, Urval urval) {
        List<Video> forst = medUrval(alla, urval);
        // Datumet är ISO (åååå-mm-dd), så strängordningen är datumordningen. Sorteringen är
        // stabil: samma dag behåller flödets ordning.
        forst.sort(Comparator.comparing(Video::datum).reversed());
        long fasta = forst.stream().filter(BilvideoService::lyftFram).count()
                + UTVALDA.stream().filter(u -> forst.stream().noneMatch(v -> v.id().equals(u.id()))).count();
        long platser = Math.max(0, ANTAL_TOTALT - fasta);
        List<Video> ut = new ArrayList<>();
        for (Video v : forst) {
            if (lyftFram(v)) ut.add(v);
            else if (platser-- > 0) ut.add(v);
        }
        return medUtvalda(ut);
    }

    private static boolean lyftFram(Video v) {
        return v.utvald() || v.text() != null;
    }

    /** Läser alla kanaler och urvalet samtidigt. En som inte svarar behåller sin förra lista. */
    private void uppdatera() {
        LocalDate idag = LocalDate.now(SVERIGE);
        Map<Kanal, Future<List<Video>>> svar = new LinkedHashMap<>();
        boolean nagotFel = false;
        List<Video> forra = cache;
        List<Video> nya = new ArrayList<>();
        try (var tradar = Executors.newVirtualThreadPerTaskExecutor()) {
            for (Kanal k : KANALER) {
                Callable<List<Video>> jobb = () -> parse(k, hamta(k), idag);
                svar.put(k, tradar.submit(jobb));
            }
            Callable<Urval> urvalsjobb = () -> parseUrval(hamtaUrval());
            Future<Urval> valda = tradar.submit(urvalsjobb);
            for (var e : svar.entrySet()) {
                try {
                    nya.addAll(e.getValue().get());
                } catch (Exception fel) {
                    nagotFel = true;
                    log.warn("Kunde inte hämta {}s kanalflöde: {}", e.getKey().namn(), orsak(fel));
                    if (forra == null) forra = lasSparad();
                    String namn = e.getKey().namn();
                    forra.stream().filter(v -> v.kanal().equals(namn)).forEach(nya::add);
                }
            }
            try {
                urval = valda.get();
            } catch (Exception fel) {
                nagotFel = true;
                log.warn("Kunde inte hämta nattrutinens videourval: {}", orsak(fel));
            }
        }
        if (!nya.isEmpty() && !nya.equals(forra)) spara(nya);
        cache = List.copyOf(nya);
        // Ett fel cachas kort: annars står en gammal lista i sex timmar efter en tillfällig störning.
        farskTill = System.currentTimeMillis() + (nagotFel ? RESERV_TTL : CACHE_TTL).toMillis();
    }

    private static String orsak(Exception e) {
        return String.valueOf(e.getCause() != null ? e.getCause() : e);
    }

    /**
     * Urvalet lagt på de senaste: dolda försvinner, framlyfta läggs till. Står en framlyft video
     * redan bland de senaste behåller den flödets titel och får bara textraden.
     *
     * <p>Sajten är på svenska. Autogefühls titlar är engelska, så deras klipp visas först när
     * nattrutinen skrivit en svensk titel.
     */
    static List<Video> medUrval(List<Video> senaste, Urval urval) {
        List<Video> ut = new ArrayList<>();
        for (Video ratt : senaste) {
            if (urval.dolda().contains(ratt.id())) continue;
            Video s = medSvenskTitel(ratt, urval);
            if (s == null) continue;
            String text = urval.videor().stream().filter(v -> v.id().equals(s.id()))
                    .map(Video::text).findFirst().orElse(null);
            ut.add(text == null ? s
                    : new Video(s.id(), s.titel(), s.kanal(), s.datum(), s.utvald(), s.forsaljning(), text));
        }
        for (Video v : urval.videor()) {
            Video svensk = medSvenskTitel(v, urval);
            if (svensk != null && ut.stream().noneMatch(s -> s.id().equals(v.id()))) ut.add(svensk);
        }
        return ut;
    }

    /** Videon med svensk titel, eller null när kanalen är utländsk och titeln inte är översatt. */
    private static Video medSvenskTitel(Video v, Urval urval) {
        String svensk = urval.titlar().get(v.id());
        if (svensk == null) return v.kanal().equals(UTLANDSK_KANAL) ? null : v;
        return new Video(v.id(), svensk, v.kanal(), v.datum(), v.utvald(), v.forsaljning(), v.text());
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
                    .orElse(List.of());
        } catch (Exception e) {
            log.warn("Kunde inte läsa den sparade videolistan: {}", e.toString());
            return List.of();
        }
    }

    /**
     * Kanalens spellista med bara vanliga videor (UULF + samma id), och svarar den inte: kanalens
     * vanliga flöde. Spellistan först, för i kanalflödet är ungefär hälften av de 15 posterna shorts.
     */
    String hamta(Kanal kanal) throws Exception {
        String bas = "https://www.youtube.com/feeds/videos.xml?";
        try {
            return hamtaFlode(bas + "playlist_id=UULF" + kanal.id().substring(2));
        } catch (Exception e) {
            log.warn("{}s spellista svarade inte ({}), provar kanalflödet", kanal.namn(), e.toString());
            return hamtaFlode(bas + "channel_id=" + kanal.id());
        }
    }

    private String hamtaFlode(String url) throws Exception {
        return hamtaAdress(url, "application/atom+xml, application/xml");
    }

    String hamtaUrval() throws Exception {
        return hamtaAdress(caradviceUrl + "/api/bilvideo-urval", "application/json");
    }

    private String hamtaAdress(String url, String accept) throws Exception {
        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(url))
                .header("User-Agent", USER_AGENT)
                .header("Accept", accept)
                .timeout(Duration.ofSeconds(15))
                .GET()
                .build();
        HttpResponse<String> svar = http.send(req, HttpResponse.BodyHandlers.ofString());
        if (svar.statusCode() != 200) throw new IllegalStateException("HTTP " + svar.statusCode());
        return svar.body();
    }

    /**
     * Kanalens flöde till dess senaste vanliga videor, nyast först, högst {@link #MAX_DAGAR} dagar
     * gamla räknat från {@code idag}.
     *
     * <p>Studio Esses månadsgenomgångar märks som försäljning, och bara den senaste visas: i
     * december stod oktobers ("Nu får Volvo lugna ner sig") kvar bredvid novembers, och användaren
     * tyckte med rätta att den var för gammal.
     *
     * @throws IllegalStateException om svaret inte innehåller några poster alls
     */
    static List<Video> parse(Kanal kanal, String xml, LocalDate idag) {
        Document doc = Jsoup.parse(xml, "", Parser.xmlParser());
        if (doc.select("entry").isEmpty()) throw new IllegalStateException("flödet är tomt");
        String grans = idag.minusDays(MAX_DAGAR).toString();
        String forsaljningsgrans = idag.minusDays(FORSALJNING_MAX_DAGAR).toString();
        boolean harForsaljning = false;
        List<Video> ut = new ArrayList<>();
        for (Video v : vanligaVideor(doc, kanal)) {
            if (ut.size() >= kanal.antal()) break;
            if (v.datum().compareTo(grans) < 0) continue;
            if (kanal.baraElbil() && (!ELBIL.matcher(v.titel()).find() || INTE_ELBIL.matcher(v.titel()).find())) continue;
            if (kanal.namn().equals(FORSALJNING_KANAL) && FORSALJNING.matcher(v.titel()).find()) {
                if (harForsaljning || v.datum().compareTo(forsaljningsgrans) < 0) continue;
                harForsaljning = true;
                v = new Video(v.id(), v.titel(), v.kanal(), v.datum(), false, true);
            }
            ut.add(v);
        }
        return ut;
    }

    /** CarAdvice {@code /api/bilvideo-urval}. En post utan giltigt id, titel, kanal eller datum hoppas över. */
    Urval parseUrval(String svar) {
        JsonNode rot = json.readTree(svar);
        List<Video> videor = new ArrayList<>();
        for (JsonNode n : rot.path("videor")) {
            String id = n.path("id").asString("");
            String titel = n.path("titel").asString("").trim();
            String kanal = n.path("kanal").asString("").trim();
            String datum = n.path("datum").asString("");
            String text = n.path("text").asString("").trim();
            if (!VIDEO_ID.matcher(id).matches() || titel.isEmpty() || kanal.isEmpty()
                    || !datum.matches("\\d{4}-\\d{2}-\\d{2}")) continue;
            videor.add(new Video(id, titel, kanal, datum, true, false, text.isEmpty() ? null : text));
        }
        Set<String> dolda = new HashSet<>();
        rot.path("dolda").forEach(n -> dolda.add(n.asString("")));
        Map<String, String> titlar = new LinkedHashMap<>();
        rot.path("titlar").properties().forEach(e -> {
            String titel = e.getValue().asString("").trim();
            if (!titel.isEmpty()) titlar.put(e.getKey(), titel);
        });
        return new Urval(List.copyOf(videor), Set.copyOf(dolda), Map.copyOf(titlar));
    }

    /**
     * Flödets alla vanliga videor i flödets ordning, nyast först.
     *
     * <p>En short känns igen på två sätt, och båda räcker: länken går till {@code /shorts/}
     * i stället för {@code /watch}, eller titeln bär {@code #shorts}. Länken är det säkra
     * tecknet — titeltaggen är kanalens egen vana och kan utebli.
     */
    private static List<Video> vanligaVideor(Document doc, Kanal kanal) {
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
            ut.add(new Video(id, kanal.rensa(titel), kanal.namn(), datum, false));
        }
        return ut;
    }
}
