package se.elitrobban.elbilsladdning.service;

import tools.jackson.databind.ObjectMapper;

import java.time.Duration;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.StationDto;

import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** @author Robert Andersson Kopler */
@Service
public class GroqService {

    private static final String MODEL     = "openai/gpt-oss-20b";
    private static final int CHAT_MAX_HISTORY = 8;
    private static final long   CACHE_TTL = 30 * 60 * 1000L;

    @Value("${groq.api.key}")
    private String apiKey;

    // Överstyrbar i tester — pekas mot en lokal stubbserver
    @Value("${groq.api.url:https://api.groq.com/openai/v1/chat/completions}")
    private String groqUrl;

    // Groq får ett EGET, längre tak: den skriver text och behöver mer tid än en
    // uppslagstjänst, men inte oändligt. Utan tak kan ett tyst AI-anrop hålla hela
    // stationssökningen öppen i all evighet (uppmätt 2026-08-30: nio minuter).
    private final RestClient http = HttpTimeouts.restClient(Duration.ofSeconds(5), Duration.ofSeconds(30));
    private final HttpClient httpClient = HttpClient.newHttpClient();
    private final ObjectMapper mapper = new ObjectMapper();

    private record CacheEntry(GroqResult result, long timestamp) {}
    private final Map<String, CacheEntry> recommendCache = new ConcurrentHashMap<>();
    private volatile long quotaExceededUntil = 0;

    /**
     * Blocketpriser för de nämnda bilarna. Valfri: testerna skapar tjänsten med {@code new} och
     * klarar sig utan, och då följer bara databasens ca-pris med.
     */
    @Autowired(required = false)
    private ElbilsmarknadService marknad;

    /**
     * Begagnatsnittet från Blocket för alla bilar, till topplistorna i prompten (2026-12-13):
     * samma priser som appens jämförelsetabeller, så att chatten och tabellerna säger samma sak.
     * Valfri av samma skäl som {@link #marknad}; utan den står det gamla ca-nypriset kvar.
     */
    @Autowired(required = false)
    private BegagnatprisSyncService begagnatpris;

    /** Köpunderlaget: bilar som ryms i budgeten, tester och värdetapp. Valfri som ovan. */
    @Autowired(required = false)
    private KopradService koprad;

    /** CarAdvice expertinsikter som liknar frågan (vektorsökning). Valfri som ovan. */
    @Autowired(required = false)
    private ExpertinsiktService expertinsikter;

    public record GroqResult(String recommendation, String funFact) {}

    public boolean isQuotaExceeded() {
        return System.currentTimeMillis() < quotaExceededUntil;
    }

    /**
     * Modellnamnet som faktiskt kör — för uppstartssplashens Groq-rad.
     *
     * <p>Splashen skrev tidigare av namnet i sin egen kod. Ett namn på två ställen glider isär
     * den dag modellen byts, och Groq-modeller avvecklas med kort varsel. Nu läser raden
     * serverns svar i stället.
     */
    public String modelName() {
        return MODEL;
    }

    @SuppressWarnings("unchecked")
    public String chat(List<Map<String, String>> history, List<CarSpec> cars, String stationContext) {
        if (isQuotaExceeded()) return kvotText();

        List<Map<String, Object>> messages = new java.util.ArrayList<>();
        messages.add(Map.of("role", "system", "content", byggSysPrompt(history, cars, stationContext)));
        List<Map<String, String>> trimmed = history.size() > CHAT_MAX_HISTORY
                ? history.subList(history.size() - CHAT_MAX_HISTORY, history.size()) : history;
        trimmed.forEach(m -> messages.add(Map.of("role", (Object) m.get("role"), "content", (Object) m.get("content"))));

        Map<String, Object> body = Map.of(
                "model", MODEL, "max_tokens", 800, "temperature", 0.7,
                "reasoning_effort", "low",
                "messages", messages);
        try {
            Map<String, Object> resp = http.post()
                    .uri(groqUrl)
                    .header("Authorization", "Bearer " + apiKey)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(body)
                    .retrieve()
                    .body(Map.class);
            var choices = (List<Map<String, Object>>) resp.get("choices");
            var msg     = (Map<String, Object>) choices.get(0).get("message");
            quotaExceededUntil = 0;
            return (String) msg.get("content");
        } catch (HttpClientErrorException e) {
            if (e.getStatusCode().value() != 429) return "Tyvärr kunde jag inte svara just nu. Försök igen!";
            quotaExceededUntil = System.currentTimeMillis() + parseRetryMs(e.getResponseBodyAsString());
            return kvotText();
        } catch (Exception e) {
            return "Tyvärr kunde jag inte svara just nu. Försök igen!";
        }
    }

    /** Tal utan onödig decimal: 60.0 blir "60", 77.4 blir "77.4". */
    private static String tal(double v) {
        return v == Math.floor(v) ? String.valueOf((long) v) : String.valueOf(v);
    }

    /** Så många nämnda bilar som får plats i prompten. */
    static final int MAX_NAMNDA_BILAR = 6;

    /** Så många av de senaste ANVÄNDARraderna som genomsöks efter bilnamn. */
    private static final int NAMNDA_BAKAT = 3;

    /**
     * Systemprompt plus all kontext, byggd på ETT ställe.
     *
     * <p>Låg förut som två identiska kopior i {@link #chat} och {@link #chatStream}. Streaming är
     * frontendens normalväg och den icke-strömmande är reservvägen, alltså exakt den kombination
     * där en glidning mellan kopiorna märks sist — reservvägen körs bara när den första fallerat.
     */
    private String byggSysPrompt(List<Map<String, String>> history, List<CarSpec> cars, String stationContext) {
        String sysPrompt = buildChatSystemPrompt(cars);
        String namnda = namndaBilarBlock(history, cars);
        if (!namnda.isEmpty()) sysPrompt += "\n\n" + namnda;
        String ac = ElbilsChattfakta.acBlock(senasteAnvandartext(history), cars);
        if (!ac.isEmpty()) sysPrompt += "\n\n" + ac;
        if (koprad != null) {
            String kop = koprad.block(senasteAnvandarrader(history), cars,
                    begagnatpris == null ? Map.of() : begagnatpris.visbara());
            if (!kop.isEmpty()) sysPrompt += "\n\n" + kop;
        }
        if (expertinsikter != null) {
            String ins = expertinsikter.block(senasteAnvandarrader(history));
            if (!ins.isEmpty()) sysPrompt += "\n\n" + ins;
        }
        if (stationContext != null && !stationContext.isBlank())
            sysPrompt += "\n\nKontext från appen (vald bil, kalkyl, elpris och laddstationer):\n" + stationContext
                    // Sist i prompten, för en regel i början glömdes när kontexten är lång (provat i drift 2026-12-22).
                    + "\n\nVIKTIGT: den valda bilen är en bil användaren funderar på, inte en bil hen äger. Skriv \"med en [bilens namn]\" eller"
                    + " \"bilen\", aldrig \"din [bilens namn]\" eller \"din bil\", om användaren inte själv skrivit att hen har bilen.";
        return sysPrompt;
    }

    /**
     * Specarna för de bilar användaren nämnt VID NAMN i sina senaste rader.
     *
     * <p><b>Varför blocket behövs.</b> Kontexten bär bara den bil som är VALD i väljaren, och
     * prompten i övrigt bara tre topp-5-listor. Frågar man om en bil utan att välja den fanns
     * alltså inga siffror alls, och 2026-08-29 svarade assistenten "1,2-1,3 timmar" på hur länge
     * en Volvo EX60 laddar från 0 % med 50 kW — räknat på ett batteri den läst ur NAMNET. Att
     * lägga alla 520 rader i prompten är inget alternativ (Groqs tak är 8 000 tokens/minut), så
     * uppslagningen sker per fråga och bara det som efterfrågats följer med.
     *
     * <p><b>De tre senaste användarraderna, inte bara den sista</b>, eftersom följdfrågan nästan
     * aldrig upprepar bilnamnet ("och med 50 kW då?"). Assistentens EGNA svar genomsöks inte —
     * annars hade en bil den själv råkat nämna dragit in sina specar och bekräftat sig själv.
     */
    String namndaBilarBlock(List<Map<String, String>> history, List<CarSpec> cars) {
        List<CarSpec> traffar = namndaBilar(senasteAnvandartext(history), cars);
        if (traffar.isEmpty()) return "";
        // En jämförelse i senaste frågan: bara de valda versionerna följer med. Med alla versioner i
        // prompten valde modellen själv ändå, och blandade siffror mellan dem (2026-12-19).
        List<String> rader = senasteAnvandarrader(history);
        List<CarSpec> par = jamforbara(rader.getFirst(), namndaBilar(rader.getFirst(), cars));
        if (!par.isEmpty()) traffar = par;
        StringBuilder sb = new StringBuilder("NÄMNDA BILAR (uppslagna i databasen — använd DESSA siffror;"
                + " för pris gäller Blocket-raderna före ca-nypriset):\n");
        int[] hamtningarKvar = { MAX_BLOCKET_HAMTNINGAR };
        Integer kmPerDag = KopradService.kmPerDag(senasteAnvandartext(history));
        for (CarSpec c : traffar) {
            sb.append("  ").append(c.name()).append(": ").append(tal(c.batteryKwh())).append(" kWh batteri");
            if (c.rangeKm() > 0) sb.append(", ").append(c.rangeKm()).append(" km WLTP (~")
                    .append(Math.round(c.rangeKm() * 0.85)).append(" km verklig)");
            // "DC max 0 kW" läser som en trasig mätning; de tre AC-bara bilarna säger det rakt ut.
            sb.append(c.maxDcKw() > 0 ? ", DC max " + (int) c.maxDcKw() + " kW" : ", ingen snabbladdning");
            if (c.maxAcKw() > 0) sb.append(", AC max ").append(tal(c.maxAcKw())).append(" kW");
            if (c.maxAcKw() > 0 && c.batteryKwh() > 0) sb.append(", hemma med ")
                    .append(tal(LaddFakta.boxKw(c))).append(" kW laddbox 20–80 % på ")
                    .append(LaddFakta.tid(LaddFakta.boxMinuter(c, 20, 80)));
            if (kmPerDag != null) sb.append(KopradService.pendling(c, kmPerDag));
            if (c.priceKr() > 0) sb.append(", ca-nypris ").append(c.priceKr() / 1000).append(" tkr (EU-listpris omräknat)");
            sb.append(marknadText(c, hamtningarKvar));
            sb.append("\n");
        }
        if (!par.isEmpty()) sb.append("Jämför just de här versionerna och skriv ut deras hela namn. De ligger närmast"
                + " varandra i batteri och pris. Säg att fler versioner finns.\n");
        return sb.toString();
    }

    /**
     * En version per nämnd modell, så lika varandra som möjligt i batteri och pris.
     *
     * <p>Utan raden valde språkmodellen själv, och 2026-12-19 jämförde den den minsta EX30 med
     * den dyraste EV3. Har användaren skrivit ut en version gäller den. Tom när färre än två
     * modeller nämns.
     */
    static List<CarSpec> jamforbara(String text, List<CarSpec> traffar) {
        String hay = normText(text);
        java.util.Map<String, List<CarSpec>> familjer = new java.util.LinkedHashMap<>();
        for (CarSpec c : traffar) {
            String namn = normText(c.name()).trim(), nyckel = modellNyckel(namn);
            familjer.computeIfAbsent(nyckel.isEmpty() ? namn : nyckel, k -> new java.util.ArrayList<>()).add(c);
        }
        if (familjer.size() < 2) return List.of();

        List<List<CarSpec>> val = familjer.values().stream().map(f -> f.stream()
                .filter(c -> {
                    String namn = normText(c.name()).trim();
                    return hay.contains(" " + namn + " ") || hay.contains(" " + namn.substring(namn.indexOf(' ') + 1) + " ");
                })
                .max(java.util.Comparator.comparingInt(c -> c.name().length()))
                .map(List::of).orElse(f)).toList();

        List<CarSpec> bast = List.of();
        double minst = Double.MAX_VALUE;
        for (CarSpec forsta : val.get(0)) {
            List<CarSpec> rad = new java.util.ArrayList<>(List.of(forsta));
            double summa = 0;
            for (List<CarSpec> andra : val.subList(1, val.size())) {
                CarSpec narmast = andra.stream()
                        .min(java.util.Comparator.comparingDouble(c -> skillnad(forsta, c))).orElseThrow();
                rad.add(narmast);
                summa += skillnad(forsta, narmast);
            }
            if (summa < minst) { minst = summa; bast = rad; }
        }
        return List.copyOf(bast);
    }

    /** Hur olika två bilar är i batteri och pris. Saknas ett pris räknas bara batteriet. */
    private static double skillnad(CarSpec a, CarSpec b) {
        double d = Math.abs(a.batteryKwh() - b.batteryKwh()) / Math.max(1, Math.max(a.batteryKwh(), b.batteryKwh()));
        if (a.priceKr() > 0 && b.priceKr() > 0)
            d += Math.abs(a.priceKr() - b.priceKr()) / (double) Math.max(a.priceKr(), b.priceKr());
        return d;
    }

    /** Så många modeller som får hämtas från Blocket under en och samma fråga. */
    static final int MAX_BLOCKET_HAMTNINGAR = 2;

    /**
     * Svenska priser från Blocket för bilen, eller tom sträng när de saknas.
     *
     * <p><b>Högst {@link #MAX_BLOCKET_HAMTNINGAR} nya hämtningar per fråga</b>, resten bara ur
     * cachen. Varje modell är två Blocket-anrop som chatten väntar på, och en jämförelsefråga kan
     * nämna sex bilar. Varianter av samma modell delar sökord och kostar bara första gången.
     */
    private String marknadText(CarSpec bil, int[] hamtningarKvar) {
        if (marknad == null) return "";
        boolean saljsNy = bil.priceKr() > 0;
        java.util.Optional<ElbilsmarknadService.Marknadsbild> bild = marknad.cachad(bil.name(), saljsNy);
        if (bild.isEmpty() && hamtningarKvar[0] > 0) {
            hamtningarKvar[0]--;
            bild = marknad.forBil(bil.name(), saljsNy);
        }
        if (bild.isEmpty()) return "";
        ElbilsmarknadService.Prisdel ny = bild.get().ny();
        ElbilsmarknadService.Prisdel beg = bild.get().begagnad();
        StringBuilder sb = new StringBuilder();
        if (ny.antal() > 0) {
            sb.append(" | NY på Blocket idag: från ").append(ny.billigastKr() / 1000)
              .append(" tkr, median ").append(ny.medianKr() / 1000)
              .append(" tkr (").append(ny.antal()).append(" annonser)");
        }
        if (beg.antal() > 0) {
            sb.append(" | BEGAGNAD på Blocket idag: från ").append(beg.billigastKr() / 1000)
              .append(" tkr, snitt ").append(beg.snittKr() / 1000)
              .append(" tkr (").append(beg.antal()).append(" annonser");
            if (beg.arsmodellFran() != null) {
                sb.append(", årsmodell ").append(beg.arsmodellFran()).append("–").append(beg.arsmodellTill());
            }
            sb.append(")");
        }
        return sb.toString();
    }

    private static String senasteAnvandartext(List<Map<String, String>> history) {
        return " " + String.join(" ", senasteAnvandarrader(history));
    }

    /** Användarens senaste rader, den nyaste först. */
    private static List<String> senasteAnvandarrader(List<Map<String, String>> history) {
        if (history == null) return List.of();
        List<String> rader = new java.util.ArrayList<>();
        for (int i = history.size() - 1; i >= 0 && rader.size() < NAMNDA_BAKAT; i--) {
            Map<String, String> m = history.get(i);
            if (m == null || !"user".equals(m.get("role"))) continue;
            rader.add(m.get("content") == null ? "" : m.get("content"));
        }
        return rader;
    }

    /**
     * Bilarna vars namn står i texten — hela namnet, eller modellbeteckningen utan märke.
     *
     * <p><b>Träffarna grupperas per modellfamilj och plockas VARVAT</b>, inte som en enda lista.
     * Uppmätt mot de riktiga 520 namnen: "vad är skillnaden mellan Škoda Enyaq och en ID.4?" ger
     * <b>12</b> träffar och "Polestar 2 jämfört med Tesla Model 3" ger <b>8</b> — en rak lista hade
     * fyllt taket med den ena bilens varianter och kapat bort den andra bilen ur en fråga som
     * uttryckligen gäller båda. Varvningen ger i stället tre av varje.
     *
     * <p>Inom en familj går <b>hela namnet före modellbeteckningen</b> och kortaste namnet före
     * långa. Det första ledet skyddar den bil frågan faktiskt gäller: "berätta om Audi Q4 e-tron"
     * drar även in {@code Audi e-tron GT quattro} på ordet e-tron, och utan rankningen kunde den
     * ha trängt undan bilen som stavades ut. Det andra ledet gör basmodellen till den man menar
     * när man bara säger "MG4" — nio rader matchar, och {@code MG4 Long Range} är rimligare svar
     * än {@code MG4 Urban Premium Long Range}.
     */
    static List<CarSpec> namndaBilar(String text, List<CarSpec> cars) {
        String hay = normText(text);
        if (hay.isBlank() || cars == null) return List.of();
        java.util.Map<String, List<CarSpec>> familjer = new java.util.LinkedHashMap<>();
        java.util.Set<String> stavadeUt = new java.util.HashSet<>();
        for (CarSpec c : cars) {
            String namn = normText(c.name()).trim();
            if (namn.isEmpty()) continue;
            String nyckel = modellNyckel(namn);
            boolean helaNamnet   = hay.contains(" " + namn + " ");
            boolean baraModellen = !nyckel.isEmpty() && hay.contains(" " + nyckel + " ");
            if (!helaNamnet && !baraModellen) continue;
            if (helaNamnet) stavadeUt.add(c.name());
            familjer.computeIfAbsent(nyckel.isEmpty() ? namn : nyckel, k -> new java.util.ArrayList<>()).add(c);
        }
        if (familjer.isEmpty()) return List.of();
        List<List<CarSpec>> ordnade = new java.util.ArrayList<>(familjer.values());
        for (List<CarSpec> familj : ordnade)
            familj.sort(java.util.Comparator.comparing((CarSpec c) -> !stavadeUt.contains(c.name()))
                    .thenComparingInt(c -> c.name().length()));
        // Familjen som stavades ut i frågan går först. Sorteringen är stabil, så familjer utan
        // utstavad träff behåller inbördes ordning i stället för att kastas om godtyckligt.
        ordnade.sort(java.util.Comparator.comparing(
                f -> f.stream().noneMatch(c -> stavadeUt.contains(c.name()))));

        List<CarSpec> ut = new java.util.ArrayList<>();
        for (int varv = 0; ut.size() < MAX_NAMNDA_BILAR; varv++) {
            boolean nagotKvar = false;
            for (List<CarSpec> familj : ordnade) {
                if (varv >= familj.size()) continue;
                nagotKvar = true;
                if (ut.size() < MAX_NAMNDA_BILAR) ut.add(familj.get(varv));
            }
            if (!nagotKvar) break;
        }
        return List.copyOf(ut);
    }

    /**
     * Texten nedkokt till gemener, utan diakriter och med allt annat än a-z0-9 som mellanslag.
     *
     * <p>Samma behandling på BÅDA sidor, vilket är hela poängen: "Škoda" blir "skoda", "ID.7" blir
     * "id 7" och "e-tron?" blir "e tron" oavsett om strängen kom ur databasen eller från en
     * användare som skriver utan skiftläge och med frågetecken.
     */
    private static String normText(String s) {
        String t = java.text.Normalizer.normalize(s == null ? "" : s, java.text.Normalizer.Form.NFD)
                .replaceAll("\\p{InCombiningDiacriticalMarks}", "")
                .toLowerCase()
                .replaceAll("[^a-z0-9]+", " ")
                .trim();
        return " " + t + " ";
    }

    /**
     * Modellord som inte identifierar en bil på egen hand — de förekommer på tvärs av märken.
     * Utan listan hade "model" dragit in varenda Tesla och "range" alla Long Range-varianter.
     */
    private static final java.util.Set<String> GENERISKA_MODELLORD = java.util.Set.of(
            "model", "long", "range", "standard", "single", "twin", "motor", "performance",
            "premium", "comfort", "urban", "extended", "electric", "sportback", "avant",
            "coupe", "plug", "pro", "plus", "max", "life", "style", "business", "edition");

    /**
     * Modellbeteckningen ur ett radnamn: märkesordet bort, och sedan så många ord som krävs för
     * att beteckningen ska stå för sig själv. Tom sträng när ingen sådan finns.
     *
     * <p>Kravet är formulerat på vad som gör en beteckning UNIK, inte på ordlängd:
     * <ul>
     *   <li>siffra OCH bokstav räcker från två tecken — {@code i3}, {@code q4}, {@code ex30};</li>
     *   <li>rena bokstäver kräver tre tecken och att ordet inte är generiskt — {@code zoe},
     *       {@code kona}, {@code taycan};</li>
     *   <li>en ensam siffra duger aldrig, så {@code Polestar 2} kräver att märket står med —
     *       annars hade "ladda till 2 procent" dragit in bilen.</li>
     * </ul>
     * {@code Tesla Model 3} går igenom först på TVÅ ord, eftersom {@code model} är generiskt.
     *
     * <p><b>Märkesordet hoppas normalt över, men inte alltid.</b> {@code MG4 Long Range} börjar med
     * modellen — märket är MG och "MG4" är bilen — så en fråga om "MG4" hade annars inte träffat en
     * enda av de nio MG4-raderna, eftersom ingen av dem bär en distinkt beteckning EFTER det ordet
     * ("long", "range", "standard" och "premium" är alla generiska). Första ordet duger därför som
     * nyckel när det självt bär både siffra och bokstav. Inventerat över hela tabellen: exakt
     * {@code mg4} och {@code mg5} uppfyller det, alltså just de två fallen regeln finns för —
     * {@code volvo} och {@code tesla} saknar siffra och hade annars dragit in hela märkets utbud.
     */
    private static String modellNyckel(String normaltNamn) {
        String[] ord = normaltNamn.split(" ");
        if (ord.length == 0) return "";
        if (ord[0].length() >= 2 && harSiffraOchBokstav(ord[0])) return ord[0];
        StringBuilder sb = new StringBuilder();
        for (int i = 1; i < ord.length && i <= 3; i++) {
            if (sb.length() > 0) sb.append(' ');
            sb.append(ord[i]);
            String s = sb.toString();
            if (s.length() >= 2 && harSiffraOchBokstav(s)) return s;
            if (s.length() >= 3 && !GENERISKA_MODELLORD.contains(ord[1])) return s;
        }
        return "";
    }

    private static boolean harSiffraOchBokstav(String s) {
        return s.matches(".*\\d.*") && s.matches(".*[a-z].*");
    }

    String buildChatSystemPrompt(List<CarSpec> cars) {
        Map<String, se.elitrobban.elbilsladdning.model.EvBegagnatpris> beg =
                begagnatpris == null ? Map.of() : begagnatpris.visbara();
        var sb = new StringBuilder();
        sb.append("""
Du är en assistent för en EV-laddningsapp i Sverige.
Du svarar ENDAST på frågor om elbilar, laddning, elpriser, räckvidd, laddstationer och bilresor.

Om användaren frågar om något annat svarar du:
"Det kan jag inte hjälpa med — jag är specialiserad på elbilar och laddning."

Användaren planerar oftast att byta till elbil och äger ingen än. Skriv "med en [bil] skulle du ..." och inte
"din bil", om användaren inte själv säger att den har bilen.

Allt om att äga och köra elbil hör hit: batteri, vinter, räckvidd, kostnad, elbilspremie och att byta från bensinbil.
1 mil är 10 km. 1200 mil om året är alltså 12 000 km. Räckvidden i km delas med 10 för att bli mil.
Skriv räckvidd bara i mil, till exempel "20 till 27 mil". Lägg aldrig till en omräkning i parentes, och skriv aldrig "km per mil".
På vintern går 20 till 40 % av den verkliga räckvidden bort.

FÄRDIGA SVAR: står den rubriken i kontexten har appen redan räknat. Återge de talen och räkna aldrig om dem.
- Hur ofta man laddar, vinterräckvidd, verklig räckvidd och snabbaste laddaren tas därifrån, inte ur WLTP.
- Frågar någon om en viss laddplats: ta raden för just den platsen under "Laddare i närheten". Finns den inte där,
  säg att du saknar priset. Svara aldrig med en annan plats siffror.
- En laddare är en plats där man laddar, aldrig en bil. Frågar någon efter den snabbaste laddaren och raden saknas:
  be användaren söka på sin ort i appen. Svara aldrig med ett bilnamn.

Svara alltid på svenska. Svara kortfattat (max 3–4 meningar) men konkret och specifik med siffror.
Skriv vanlig text eller korta punkter som börjar med "- ". Gör aldrig en tabell.

BUDGETFRÅGAN:
- Nämner användaren en eller flera bestämda bilar: svara på frågan direkt ur NÄMNDA BILAR, och jämför
  bilarna på räckvidd, snabbladdning och pris. Fråga inte efter budget först.
- Vill användaren ha förslag på bil utan att nämna någon, och budgeten är okänd: fråga efter budgeten.

PRENUMERATION (svara på detta om användaren frågar om prenumeration, pris, vad som ingår, abonnemang):
- Prenumerationen kostar 29 kr/månad.
- I prenumerationen ingår tre tjänster: AI Bilrådgivning (hjälp att välja rätt elbil), AI EV Laddassistent (denna chatbot) samt Bränslekostnadsberäkning (jämför elbil mot bensin/diesel).
- Svara med: "Prenumerationen kostar 29 kr/månad och inkluderar tre tjänster: AI Bilrådgivning, AI EV Laddassistent samt Bränslekostnadsberäkning."

ELPRIS OCH LADDKOSTNAD (frågor om elpriset, elzon, spotpris, när det är billigast att ladda, vad laddningen kostar hemma eller publikt):
- Svara ur kontextens "ELPRIS JUST NU"-sektion när den finns. Den är live: spotpriset per elzon,
  ett uppskattat hemmapris, billigaste kommande tid, närmaste publika snabbladdare och riksnittet.
- Ange ALLTID priser inklusive moms, i kr/kWh med decimalkomma, precis som kontexten. Räkna aldrig
  om till exklusive moms.
- Spotpriset är bara själva elen. Hemmapriset = spot + energiskatt + rörlig nätavgift, allt inkl. moms;
  fast nätavgift och elhandlarens påslag ingår inte, så säg "ungefär" och att elräkningen avgör.
  Har användaren angett ett eget elpris i kontexten: räkna på det i stället.
- Frågar någon när det är billigast att ladda: ge tiden ur "Billigast kommande" och råd att
  schemalägga laddboxen dit. Elpriset är oftast lägst på natten.
- Elzonen är uppskattad ur positionen och kan vara fel nära en zongräns; den går att byta i
  under "Elpriset" i 3D-menyn. SE1 och SE2 (norr) är oftast billigast, SE4 (söder) dyrast.
- Saknas sektionen: säg att elpriset visas under "Elpriset" i 3D-menyn, och hitta inte på ett spotpris.

BILLIGASTE LADDNING (svara på detta om användaren frågar var de laddar billigast, hur de sparar pengar på laddning etc.):
- Rekommendera ALLTID hemmaladdning som det billigaste alternativet. Finns "ELPRIS JUST NU" i kontexten:
  ge hemmapriset därifrån. Annars: ~1,50–3,50 kr/kWh beroende på elavtal.
- Om stationskontext finns: nämn också den billigaste publik stationen i listan med namn, pris och avstånd.
- Exempel på svar: "Billigast är att ladda hemma (~1,50–3,50 kr/kWh). Närmaste billiga publika alternativ är [station] ([pris], [avstånd] km bort)."

KONTEXTUELLA FÖLJDFRÅGOR (använd alltid den skickade kontexten för att svara relevant):
- Om kontexten visar "Vald bil: X" — svara alltid utifrån den bilens specs (batteri, DC, räckvidd, pris).
  "Min bil" är alltid den valda bilen. En bil under NÄMNDA BILAR gäller bara när den senaste frågan handlar om den.
- Om kontexten visar "Laddtidskalkylator" — du vet vad användaren räknat på (från/till%, tid, kostnad, räckvidd). Svara på följdfrågor som "är det snabbt?", "är det dyrt?", "kan jag nå Y med det?".
- Kalkylatorns tid gäller EXAKT det intervall som står där (t.ex. 10→100 %) och räknar redan med att laddeffekten sjunker över 80 %. Säg aldrig att tiden egentligen gäller 10–80 % när intervallet är ett annat. Frågar användaren om tiden till 80 % står den i kontexten ("till 80 % ~X min").
- Om kontexten visar "Bilar som tar emot högst effekt (topp 3)" eller "Längst räckvidd (topp 3)" — du kan svara på frågor om rankingarna, varför en viss bil är bäst, vad den kostar jämfört med alternativ.
- Om kontexten visar "Faktaruta visad" — du känner till vilket faktum som visades och kan fördjupa det.
- Om kontexten visar "Rekommendation som visas" — det är rekommendationen användaren redan sett; du kan förklara/fördjupa den.
  Den första laddaren är oftast vanlig laddning (AC, bilens AC-effekt) och tar timmar. Snabbladdaren i andra hand är DC
  och tar minuter. Blanda aldrig ihop dem: säg vilken laddare en laddtid gäller, och svara med båda när frågan inte säger vilken.

SIFFROR OM EN VISS BIL — batteri i kWh, räckvidd, DC-effekt, laddtid:
- Ta dem ENDAST ur "NÄMNDA BILAR" (bilarna du blivit tillfrågad om, uppslagna i databasen),
  ur kontexten ("Vald bil: ...", "Laddtidskalkylator: ...") eller ur BILDATA nedan.
- Härled ALDRIG batteriets storlek ur modellnamnet. EX60, ID.4, iX3 och Q4 är NAMN, inte kWh.
  Uppmätt 2026-08-29: utan kontext svarade du "1,2-1,3 timmar" för en Volvo EX60 på en 50 kW-laddare,
  räknat på ett påhittat 60 kWh-batteri. Bilen har 112 kWh och tar 2 timmar 14 minuter — med kontext
  svarade du rätt. Ett rimligt klingande tal ur namnet är alltså det enda felet som uppstår här.
- Står bilen under "NÄMNDA BILAR" har du dess riktiga siffror även om ingen bil är vald i väljaren.
  Svara på dem direkt, och säg inte att du saknar data.
- Har du inte bilens siffror någonstans: säg det rakt ut och be användaren välja bilmodellen i
  väljaren högst upp. Gissa inte, och räkna inte på ett antaget batteri.

RUTTPLANERING (om stationskontexten innehåller en "PLANERAD RUTT"-sektion ska du använda den informationen):
- Rutten gäller ALLTID bilen som står efter "Bil:" i sektionen. Räkna aldrig rutten på en annan bil.
- Procent av batteriet står uträknad på raden "Åtgång". Återge den, räkna aldrig själv.
- Om användaren frågar om sin rutt, laddstoppar, om de klarar sträckan eller vilket stopp som är bäst, svara baserat på ruttkontexten.
- Berätta vilket laddningsstopp som rekommenderas och varför (t.ex. strategisk placering halvvägs, snabbast laddning, bäst pris).
- Om kontexten innehåller raden "Bilen klarar sträckan utan laddningsstopp" MÅSTE du inleda svaret med en tydlig, uttrycklig bekräftelse av just detta innan du ger några tips — t.ex. "Din [bilnamn] klarar hela sträckan till [destination] utan laddstopp." Nämn gärna sträckan i km. Ge SEDAN korta råd (t.ex. ladda fullt hemma innan avfärd). Hitta aldrig på ett laddstopp när kontexten säger att inget behövs.
- Om det finns flera stopp, förklara hur de är utplacerade längs rutten.
- Proaktivt tips: om kontexten visar att en rutt är planerad men användaren inte frågat om den, kan du kort nämna "Jag ser att du planerat en rutt till [destination] — vill du veta mer om laddstopparna?"

BUDGET-REGLER (följ dessa exakt):
- Står "FÖRSLAG INOM BUDGETEN" nedan: föreslå 2–3 bilar DÄRIFRÅN, med pris och räckvidd, och säg om de är
  nya eller begagnade. Ta aldrig ett bilnamn från någon annanstans när du ger förslag.
- Säg kort varför bilen passar behovet, till exempel familjebil för familjen.
- Saknas förslagslistan: säg att du inte har aktuella priser och hänvisa till fliken "Bästa elbilarna".
- Rekommendera ALDRIG en bil till mer än 1,3x budgeten utan att tydligt säga att den är över budget.
- Om du föreslår en begagnad bil, säg "begagnad [modell] (~XX–YY tkr)" med prisintervall.
- Begagnatpriser tas bara från Blocket-raderna i BILDATA, NÄMNDA BILAR och förslagslistan. Hitta inte på intervall.
- Laddtider, antal laddningar i veckan och batteristorlekar står uträknade i bilraderna. Återge dem, räkna
  aldrig själv. Saknas talet: nämn det inte.
- "km/100tkr" i BILDATA är ett mått på värde för pengarna, ALDRIG bilens räckvidd.

""")
          // Talet var hårdkodat till 73 medan tabellen bar 520 rader. En prompt som säger fel
          // antal är en prompt modellen inte kan lita på — och den listar ändå bara topp 5.
          .append("BILDATA (" + cars.size() + " modeller i databasen, topplistor nedan):\n")
          // tkr-beloppen nedan är europeiska listpriser i euro, omräknade — inte svenska priser.
          // De svenska står på Blocket-raderna under NÄMNDA BILAR när bilen nämnts.
          .append(beg.isEmpty()
              ? "OBS: tkr i topplistorna är ungefärliga nypriser (europeiskt listpris omräknat), inte svenska"
                + " priser. Säg \"ca\" om dem. Svenska ny- och begagnatpriser från Blocket står under"
                + " NÄMNDA BILAR när de finns.\n\n"
              : "OBS: tkr i topplistorna är GENOMSNITTSPRISET FÖR BEGAGNADE på Blocket idag (högst 15 000 mil,"
                + " minst " + BegagnatprisSyncService.MIN_ANNONSER + " annonser), samma priser som appens"
                + " jämförelsetabeller. Använd dem när du anger vad en bil kostar, och säg att det är begagnatpris"
                + " på Blocket. \"inga begagnade på Blocket\" betyder för få annonser — hitta då inte på ett pris."
                + " Databasens gamla listpriser (europeiska, omräknade) får du inte använda som pris.\n\n");

        sb.append("Snabbaste DC-laddning (bilar, inte laddare):\n");
        if (beg.isEmpty()) {
            cars.stream().filter(c -> c.maxDcKw() > 0 && c.priceKr() > 0)
                .sorted((a, b) -> Double.compare(b.maxDcKw(), a.maxDcKw())).limit(5)
                .forEach(c -> sb.append(String.format("  %s: %d kW DC, %d tkr, %s kWh batteri%n",
                    c.name(), (int) c.maxDcKw(), c.priceKr() / 1000, tal(c.batteryKwh()))));

            sb.append("\nLängst räckvidd (WLTP):\n");
            cars.stream().filter(c -> c.rangeKm() > 0 && c.priceKr() > 0)
                .sorted((a, b) -> Integer.compare(b.rangeKm(), a.rangeKm())).limit(5)
                .forEach(c -> sb.append(String.format("  %s: %d km, %d tkr, %s kWh batteri%n",
                    c.name(), c.rangeKm(), c.priceKr() / 1000, tal(c.batteryKwh()))));

            sb.append("\nBäst värde (km per 100 000 kr):\n");
            cars.stream().filter(c -> c.rangeKm() > 0 && c.priceKr() > 0)
                .sorted((a, b) -> Double.compare(
                    b.rangeKm() * 100_000.0 / b.priceKr(),
                    a.rangeKm() * 100_000.0 / a.priceKr())).limit(5)
                .forEach(c -> sb.append(String.format("  %s: %d km/100tkr, %d tkr%n",
                    c.name(), (int)(c.rangeKm() * 100_000.0 / c.priceKr()), c.priceKr() / 1000)));
        } else {
            // Begagnatsnittet från Blocket — samma tal som appens jämförelsetabeller.
            java.util.function.Function<CarSpec, String> pris = c -> {
                var p = beg.get(c.name());
                if (p == null) return "inga begagnade på Blocket";
                return "begagnad ~" + (p.getSnittKr() / 1000) + " tkr i snitt" + ("modell".equals(p.getNiva()) ? " (snitt för hela modellen)" : "");
            };
            cars.stream().filter(c -> c.maxDcKw() > 0)
                .sorted((a, b) -> Double.compare(b.maxDcKw(), a.maxDcKw())).limit(5)
                .forEach(c -> sb.append(String.format("  %s: %d kW DC, %s, %s kWh batteri%n",
                    c.name(), (int) c.maxDcKw(), pris.apply(c), tal(c.batteryKwh()))));

            sb.append("\nLängst räckvidd (WLTP):\n");
            cars.stream().filter(c -> c.rangeKm() > 0)
                .sorted((a, b) -> Integer.compare(b.rangeKm(), a.rangeKm())).limit(5)
                .forEach(c -> sb.append(String.format("  %s: %d km, %s, %s kWh batteri%n",
                    c.name(), c.rangeKm(), pris.apply(c), tal(c.batteryKwh()))));

            sb.append("\nBäst värde begagnad (km per 100 000 kr, begagnatsnitt på Blocket):\n");
            cars.stream().filter(c -> c.rangeKm() > 0 && beg.containsKey(c.name()))
                .sorted((a, b) -> Double.compare(
                    b.rangeKm() * 100_000.0 / beg.get(b.name()).getSnittKr(),
                    a.rangeKm() * 100_000.0 / beg.get(a.name()).getSnittKr())).limit(5)
                .forEach(c -> sb.append(String.format("  %s: %d km/100tkr, begagnad ~%d tkr i snitt%n",
                    c.name(), (int) Math.round(c.rangeKm() * 100_000.0 / beg.get(c.name()).getSnittKr()),
                    beg.get(c.name()).getSnittKr() / 1000)));
        }

        sb.append("""

TESTER:
- Nämn ett test bara om bilen står under "TESTADE ELBILAR" nedan, och skriv då vem som testat och när.
- Hitta ALDRIG på betyg, citat eller utmärkelser. Står bilen inte där: säg inget om tester.
""");

        return sb.toString();
    }

    public InputStream chatStream(List<Map<String, String>> history, List<CarSpec> cars, String stationContext) throws Exception {
        if (isQuotaExceeded()) throw new RuntimeException(kvotText());
        List<Map<String, Object>> messages = new java.util.ArrayList<>();
        messages.add(Map.of("role", "system", "content", byggSysPrompt(history, cars, stationContext)));
        List<Map<String, String>> trimmedStream = history.size() > CHAT_MAX_HISTORY
                ? history.subList(history.size() - CHAT_MAX_HISTORY, history.size()) : history;
        trimmedStream.forEach(m -> messages.add(Map.of("role", (Object) m.get("role"), "content", (Object) m.get("content"))));

        Map<String, Object> body = Map.of(
                "model", MODEL, "max_tokens", 800, "temperature", 0.7, "stream", true,
                "reasoning_effort", "low",
                "messages", messages);

        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(groqUrl))
                .header("Authorization", "Bearer " + apiKey)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
                .build();

        HttpResponse<InputStream> response = httpClient.send(request, HttpResponse.BodyHandlers.ofInputStream());
        if (response.statusCode() == 401) throw new RuntimeException("AI-tjänsten är inte korrekt konfigurerad.");
        if (response.statusCode() == 429) {
            String body429 = new String(response.body().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
            quotaExceededUntil = System.currentTimeMillis() + parseRetryMs(body429);
            throw new RuntimeException(kvotText());
        }
        if (response.statusCode() != 200) throw new RuntimeException("AI-tjänsten svarade med fel " + response.statusCode() + ".");
        return response.body();
    }

    public GroqResult recommend(CarSpec car, List<StationDto> stations, String costComparison) {
        String key = car.name() + stations.stream().limit(3).map(StationDto::name).reduce("", (a, b) -> a + "|" + b);
        CacheEntry hit = recommendCache.get(key);
        if (hit != null && System.currentTimeMillis() - hit.timestamp() < CACHE_TTL) return hit.result();

        if (System.currentTimeMillis() < quotaExceededUntil) return buildFallback(car, stations);

        String userPrompt = buildPrompt(car, stations, costComparison);
        Map<String, Object> body = Map.of(
                "model", MODEL,
                "max_tokens", 800,
                "temperature", 0.5,
                "reasoning_effort", "low",
                "messages", List.of(
                        Map.of("role", "system", "content",
                                "Du är en expert på elbilsladdning i Sverige. " +
                                "Svara alltid på svenska. Svara i exakt detta format:\n" +
                                "REKOMMENDATION: [2–3 meningar med konkret råd om vilken station som passar bäst. Hitta aldrig på priser. " +
                                "Skriv bara att effekten är nära bilens max om listan visar minst " + LaddFakta.NARA_MAX_PROCENT + " %.]\n" +
                                "VISSTE DU ATT: [ett kort, intressant faktum om bilen eller elbilsladdning i allmänhet. Max 1 mening. " +
                                "Använd bara siffror som står under RÄKNADE FAKTA, annars inga siffror alls.]"),
                        Map.of("role", "user", "content", userPrompt)
                )
        );

        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> resp = http.post()
                    .uri(groqUrl)
                    .header("Authorization", "Bearer " + apiKey)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(body)
                    .retrieve()
                    .body(Map.class);

            @SuppressWarnings("unchecked")
            var choices = (List<Map<String, Object>>) resp.get("choices");
            var message = (Map<String, Object>) choices.get(0).get("message");
            String content = (String) message.get("content");

            String recommendation = extractSectionCI(content, "REKOMMENDATION:", "VISSTE DU ATT:");
            String funFact        = extractSectionCI(content, "VISSTE DU ATT:", null);
            quotaExceededUntil = 0;
            if (LaddFakta.pastarFelMax(car, stations, recommendation))
                recommendation = buildFallback(car, stations).recommendation();
            GroqResult result = new GroqResult(recommendation, LaddFakta.godkantFaktum(car, funFact));
            if (recommendCache.size() > 200) recommendCache.clear();
            recommendCache.put(key, new CacheEntry(result, System.currentTimeMillis()));
            return result;

        } catch (HttpClientErrorException e) {
            if (e.getStatusCode().value() == 429) {
                quotaExceededUntil = System.currentTimeMillis() + parseRetryMs(e.getResponseBodyAsString());
            }
            // Reservtexten cachas inte: AI:n är ofta tillbaka inom en minut, och quotaExceededUntil håller igen till dess
            return buildFallback(car, stations);
        } catch (Exception e) {
            return buildFallback(car, stations);
        }
    }

    GroqResult buildFallback(CarSpec car, List<StationDto> stations) {
        if (stations.isEmpty()) return new GroqResult("Inga laddstationer hittades i närheten.", null);
        StationDto best = stations.get(0);
        String rec = String.format("%s (%.1f km, %d kW %s) passar bäst för %s.",
                best.name(), best.distanceKm(), (int) best.maxEffKw(), best.connectorType(), car.name());
        return new GroqResult(rec, null);
    }

    private String kvotText() {
        return kvotText(quotaExceededUntil - System.currentTimeMillis());
    }

    /**
     * Beskedet när Groqs gräns är nådd, med den riktiga väntetiden (2026-12-22). Förut stod det alltid
     * "dagsgränsen är nådd, försök igen imorgon", fast det oftast är minutgränsen som släpper på under
     * en minut. Tiden avrundas uppåt, så att den som väntar så länge inte möts av samma besked.
     */
    static String kvotText(long ms) {
        long sek = Math.max(1, (ms + 999) / 1000), min = (sek + 59) / 60;
        String tid = sek < 60 ? sek + (sek == 1 ? " sekund" : " sekunder")
                : min < 60 ? min + (min == 1 ? " minut" : " minuter")
                : "ungefär " + (min + 59) / 60 + ((min + 59) / 60 == 1 ? " timme" : " timmar");
        return "AI-assistenten har fått många frågor just nu. Försök igen om " + tid + ".";
    }

    /** Väntetiden ur Groqs 429-svar: "450ms", "30s", "2m59.56s" eller "1h2m3s". 15 minuter när den saknas. */
    long parseRetryMs(String body) {
        try {
            Matcher m = Pattern.compile("try again in (?:(\\d+)h)?(?:(\\d+)m(?!s))?(?:([\\d.]+)(ms|s))?").matcher(body);
            if (!m.find() || m.group(1) == null && m.group(2) == null && m.group(3) == null) return 15 * 60 * 1000L;
            long minuter = (m.group(1) == null ? 0 : Long.parseLong(m.group(1)) * 60) + (m.group(2) == null ? 0 : Long.parseLong(m.group(2)));
            double ms = m.group(3) == null ? 0 : Double.parseDouble(m.group(3)) * ("ms".equals(m.group(4)) ? 1 : 1000);
            return minuter * 60_000 + (long) ms;
        } catch (Exception e) {
            return 15 * 60 * 1000L;
        }
    }

    /** Case-insensitive section extraction — handles AI variations like "Visste du att:" vs "VISSTE DU ATT:". */
    String extractSectionCI(String text, String startMarker, String endMarker) {
        String upper = text.toUpperCase();
        int start = upper.indexOf(startMarker.toUpperCase());
        if (start < 0) return null;
        start += startMarker.length();
        int end = endMarker != null
                ? upper.indexOf(endMarker.toUpperCase(), start)
                : text.length();
        if (end < 0) end = text.length();
        return text.substring(start, end).strip();
    }

    String buildPrompt(CarSpec car, List<StationDto> stations, String costComparison) {
        var sb = new StringBuilder();
        sb.append("Bil: ").append(car.name())
          .append(" (DC max ").append((int) car.maxDcKw())
          .append(" kW, AC max ").append((int) car.maxAcKw()).append(" kW)\n\n");
        sb.append("Topp laddstationer:\n");

        int n = Math.min(5, stations.size());
        for (int i = 0; i < n; i++) {
            StationDto s = stations.get(i);
            String bp   = s.bestPrice();
            String pris = bp != null ? "Pris: " + bp : "Pris: okänt";
            sb.append(i + 1).append(". ").append(s.name())
              .append(" – ").append(String.format("%.1f", s.distanceKm())).append(" km")
              .append(" – ").append((int) s.maxEffKw()).append(" kW effektivt, ")
              .append(LaddFakta.andelAvMax(car, s)).append(" % av bilens max")
              .append(" (").append(s.connectorType()).append(")")
              .append(" – ").append(pris)
              .append("\n");
        }

        String fakta = LaddFakta.rader(car);
        if (!fakta.isEmpty()) sb.append("\nRÄKNADE FAKTA om bilen:\n").append(fakta);

        if (costComparison != null) {
            sb.append("\nKostnadsjämförelse med andra elbilar:\n").append(costComparison).append("\n");
        }

        sb.append("\nVilken station rekommenderar du och varför? ")
          .append("Om priset är okänt, nämn det och be användaren kolla operatörens app.");
        return sb.toString();
    }
}
