package se.elitrobban.elbilsladdning.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.EvBegagnatpris;
import se.elitrobban.elbilsladdning.model.EvValueRetentionEntry;
import se.elitrobban.elbilsladdning.repository.EvValueRetentionRepository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Underlaget till chattens köpråd: vilka elbilar som ryms i budgeten och passar behovet.
 *
 * <p><b>Koden väljer, språkmodellen formulerar.</b> Till 2026-12-19 stod bilnamnen fast i
 * prompten. En familj med 400 000 kr fick då Dacia Spring och Renault Zoe, och på frågan vad
 * som håller värdet bäst svarade assistenten med den bil som var dyrast begagnad. Nu kommer
 * förslagen ur begagnatpriserna på Blocket, appens lista över testade elbilar och de uppmätta
 * värdetappen.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class KopradService {

    private static final Logger log = LoggerFactory.getLogger(KopradService.class);

    enum Klass { SMABIL, KOMPAKT, FAMILJEBIL }

    enum Behov { FAMILJ, LITEN, ALLMANT }

    /** En bil ur appens lista "Bästa elbilarna just nu", som CarAdvice nattrutin sköter. */
    record Testad(String bil, String visa, String klass, Double betyg, String kalla, String testad, Integer prisKr) {}

    private record Modell(String borjarMed, Klass klass) {}

    /**
     * Vanliga begagnade elbilar och deras storlek, som billistan saknar. Bara storleken står här:
     * priser och räckvidd läses ur databasen, och en modell utan annonser föreslås aldrig.
     */
    private static final List<Modell> BEGAGNADE = List.of(
            new Modell("Volkswagen ID.7", Klass.FAMILJEBIL), new Modell("Tesla Model Y", Klass.FAMILJEBIL),
            new Modell("Škoda Enyaq", Klass.FAMILJEBIL), new Modell("Volkswagen ID.4", Klass.FAMILJEBIL),
            new Modell("Kia EV6", Klass.FAMILJEBIL), new Modell("Hyundai IONIQ 5", Klass.FAMILJEBIL),
            new Modell("Audi Q4 e-tron", Klass.FAMILJEBIL), new Modell("Nissan Ariya", Klass.FAMILJEBIL),
            new Modell("MG5", Klass.FAMILJEBIL),
            new Modell("Tesla Model 3", Klass.KOMPAKT), new Modell("Polestar 2", Klass.KOMPAKT),
            new Modell("Volvo EX40", Klass.KOMPAKT), new Modell("Volvo XC40 Recharge", Klass.KOMPAKT),
            new Modell("Škoda Elroq", Klass.KOMPAKT), new Modell("Kia EV3", Klass.KOMPAKT),
            new Modell("Kia Niro EV", Klass.KOMPAKT), new Modell("Hyundai Kona Electric", Klass.KOMPAKT),
            new Modell("Volkswagen ID.3", Klass.KOMPAKT), new Modell("Renault Megane E-Tech", Klass.KOMPAKT),
            new Modell("BYD Atto 3", Klass.KOMPAKT), new Modell("MG4", Klass.KOMPAKT),
            new Modell("MG ZS EV", Klass.KOMPAKT), new Modell("Nissan Leaf", Klass.KOMPAKT),
            new Modell("Volvo EX30", Klass.SMABIL), new Modell("BMW i3 120", Klass.SMABIL),
            new Modell("Fiat 500e", Klass.SMABIL), new Modell("Renault Zoe", Klass.SMABIL),
            new Modell("Hyundai INSTER", Klass.SMABIL));

    private static final int MAX_BEGAGNADE = 6, MAX_NYA = 5, MAX_OVER = 2;

    /** Värdetapp räknat på färre annonser än så säger för lite. */
    private static final int MIN_ANNONSER_VARDE = 5;

    private static final int FLAGGOR = Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE;
    private static final Pattern TUSENTAL = Pattern.compile(
            "(?<![\\d.,])(\\d{2,4})[\\s.\\u00a0\\u202f]?000(?!\\d)(?!\\s*(?:mil|km)(?!\\p{L}))");
    private static final Pattern TKR = Pattern.compile("(?<![\\d.,])(\\d{2,4})\\s*(?:tkr|tusen|k|lax)(?!\\p{L})", FLAGGOR);
    private static final Pattern MILJON = Pattern.compile("(?<![\\d.,])(\\d(?:[.,]\\d{1,2})?)\\s*(?:miljon|mkr|mille)", FLAGGOR);

    private static final Pattern DAGLIG = Pattern.compile(
            "(?<![\\d.,])(\\d{1,3}(?:[.,]\\d)?)\\s*(mil|km)\\s*(?:(?:enkel|tur och retur|t/r)\\s*)?(?:om|per|varje|/)\\s*dag", FLAGGOR);

    private static final Pattern KOP = Pattern.compile(
            "köp|budget|begagna|vilken (?:el)?bil|vilka (?:el)?bilar|bästa|bäst |förslag|föreslå|rekommend|"
                    + "alternativ|passar|bra bil|familj|prisvärd|i test|testvinn", FLAGGOR);
    private static final Pattern VARDE = Pattern.compile("värde|andrahand|tappa|fynd|sälja|sjunker", FLAGGOR);
    private static final Pattern FAMILJ = Pattern.compile("famil|barn|hund|rymlig|lastutrymme|stor bil|kombi", FLAGGOR);
    private static final Pattern LITEN = Pattern.compile("småbil|liten (?:el)?bil|stadsbil|andrabil|lättparkera", FLAGGOR);

    @Value("${caradvice.api.url:https://caradvice.onrender.com}")
    private String caradviceUrl = "https://caradvice.onrender.com";

    private final EvValueRetentionRepository varden;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    private final ObjectMapper json = new ObjectMapper();
    private volatile List<Testad> testade = List.of();

    public KopradService(EvValueRetentionRepository varden) {
        this.varden = varden;
    }

    /** Listan ändras högst en gång per natt. Svarar CarAdvice inte står förra listan kvar. */
    @Scheduled(initialDelay = 5_000L, fixedRate = 3 * 3_600_000L)
    public void hamtaTestade() {
        try {
            HttpRequest req = HttpRequest.newBuilder(URI.create(caradviceUrl + "/api/basta-elbilar"))
                    .timeout(Duration.ofSeconds(20)).GET().build();
            HttpResponse<String> svar = http.send(req, HttpResponse.BodyHandlers.ofString());
            if (svar.statusCode() != 200) throw new IllegalStateException("HTTP " + svar.statusCode());
            List<Testad> lista = tolka(json.readTree(svar.body()));
            if (!lista.isEmpty()) testade = lista;
        } catch (Exception e) {
            log.warn("Kunde inte hämta bästa elbilarna från CarAdvice ({}), förra listan står kvar", e.getMessage());
        }
    }

    static List<Testad> tolka(JsonNode rot) {
        Map<String, Testad> ut = new LinkedHashMap<>();   // samma bil kan stå i både bäst och budget
        for (JsonNode b : rot.path("bilar")) {
            String bil = b.path("bil").asString("");
            if (bil.isBlank()) continue;
            ut.putIfAbsent(bil, new Testad(bil, b.path("visa").asString(bil), b.path("klass").asString(""),
                    b.path("betyg").isNumber() ? b.path("betyg").asDouble() : null,
                    b.path("kalla").asString(""), b.path("testad").asString(""),
                    b.path("prisKr").isNumber() ? b.path("prisKr").asInt() : null));
        }
        return List.copyOf(ut.values());
    }

    void sattTestade(List<Testad> lista) {
        testade = lista;
    }

    /** Budgeten i tusen kronor, eller null. Körsträckor som "15 000 mil" räknas inte. */
    static Integer budgetTkr(String text) {
        if (text == null) return null;
        Matcher m = MILJON.matcher(text);
        if (m.find()) return rimlig((int) Math.round(Double.parseDouble(m.group(1).replace(',', '.')) * 1000));
        for (Pattern p : List.of(TUSENTAL, TKR)) {
            m = p.matcher(text);
            Integer storst = null;   // "mellan 300 000 och 400 000" är ett tak på 400 000
            while (m.find()) {
                Integer v = rimlig(Integer.parseInt(m.group(1)));
                if (v != null && (storst == null || v > storst)) storst = v;
            }
            if (storst != null) return storst;
        }
        return null;
    }

    /** Daglig körsträcka i km ur "6 mil om dagen" eller "60 km per dag", annars null. */
    static Integer kmPerDag(String text) {
        if (text == null) return null;
        Matcher m = DAGLIG.matcher(text);
        if (!m.find()) return null;
        double v = Double.parseDouble(m.group(1).replace(',', '.')) * (m.group(2).equalsIgnoreCase("mil") ? 10 : 1);
        return v >= 1 && v <= 600 ? (int) Math.round(v) : null;
    }

    /**
     * Hur ofta bilen behöver laddas vid pendling fem dagar i veckan, räknat på verklig räckvidd
     * och 20–80 %. 2026-12-19 gissade modellen "2–3 laddningar i veckan" för en bil som klarar en.
     */
    static String pendling(CarSpec c, int kmPerDag) {
        double perLaddning = c.rangeKm() * 0.85 * 0.6;
        if (perLaddning <= 0) return "";
        int ganger = (int) Math.ceil(kmPerDag * 5 / perLaddning);
        return ", vid " + kmPerDag + " km om dagen fem dagar i veckan räcker det att ladda 20–80 % "
                + (ganger == 1 ? "en gång" : ganger + " gånger") + " i veckan";
    }

    private static Integer rimlig(int tkr) {
        return tkr >= 40 && tkr <= 3000 ? tkr : null;
    }

    static Behov behov(String text) {
        if (FAMILJ.matcher(text).find()) return Behov.FAMILJ;
        return LITEN.matcher(text).find() ? Behov.LITEN : Behov.ALLMANT;
    }

    /**
     * Underlaget till prompten, eller tom sträng när frågan inte gäller ett köp.
     *
     * @param rader användarens senaste rader, den nyaste först
     * @param beg   begagnatsnittet per bil, se {@link BegagnatprisSyncService#visbara()}
     */
    String block(List<String> rader, List<CarSpec> cars, Map<String, EvBegagnatpris> beg) {
        Integer budget = null;
        for (String rad : rader) if (budget == null) budget = budgetTkr(rad);
        String text = String.join(" ", rader);
        var sb = new StringBuilder();

        if (budget != null || KOP.matcher(text).find()) {
            if (budget != null) forslag(sb, budget, behov(text), cars, beg);
            tester(sb, cars, beg);
        }
        if (VARDE.matcher(text).find()) vardetapp(sb);
        return sb.toString();
    }

    private void forslag(StringBuilder sb, int budget, Behov behov, List<CarSpec> cars, Map<String, EvBegagnatpris> beg) {
        sb.append("FÖRSLAG INOM BUDGETEN ").append(budget).append(" tkr")
          .append(switch (behov) {
              case FAMILJ -> " FÖR FAMILJ (småbilar är bortvalda)";
              case LITEN -> " FÖR DEN SOM VILL HA EN LITEN BIL";
              case ALLMANT -> "";
          })
          .append(" — uträknade av appen. Föreslå bara bilar härifrån, 2–3 stycken:\n");

        List<String> begagnade = begagnade(budget, behov, cars, beg);
        if (begagnade.isEmpty()) sb.append("  Begagnade: inga med tillräckligt många annonser på Blocket ryms i budgeten\n");
        else begagnade.forEach(r -> sb.append("  Begagnad ").append(r).append("\n"));

        List<String> nya = new ArrayList<>(), over = new ArrayList<>();
        testade.stream().filter(t -> passar(t, behov))
                .filter(t -> nypris(t, cars) > 0)
                .sorted(Comparator.comparingInt((Testad t) -> nypris(t, cars)).reversed())
                .forEach(t -> {
                    int tkr = nypris(t, cars) / 1000;
                    if (tkr <= budget && nya.size() < MAX_NYA) nya.add(nyRad(t, cars));
                });
        testade.stream().filter(t -> passar(t, behov))
                .filter(t -> nypris(t, cars) / 1000 > budget && nypris(t, cars) / 1000 <= budget * 1.2)
                .sorted(Comparator.comparingInt(t -> nypris(t, cars)))
                .limit(MAX_OVER).forEach(t -> over.add(nyRad(t, cars)));
        if (nya.isEmpty()) sb.append("  Nya: ingen testad bil som passar ryms i budgeten\n");
        nya.forEach(r -> sb.append("  Ny ").append(r).append("\n"));
        over.forEach(r -> sb.append("  ÖVER BUDGET, säg det om du nämner den: ny ").append(r).append("\n"));
        sb.append("\n");
    }

    /** Per modell den version som räcker längst och ryms, familjebilar före mindre bilar. */
    private static List<String> begagnade(int budget, Behov behov, List<CarSpec> cars, Map<String, EvBegagnatpris> beg) {
        record Val(CarSpec bil, Klass klass, int tkr) {}
        List<Val> val = new ArrayList<>();
        for (Modell m : BEGAGNADE) {
            if (behov == Behov.FAMILJ && m.klass() == Klass.SMABIL) continue;
            if (behov == Behov.LITEN && m.klass() != Klass.SMABIL) continue;
            cars.stream()
                .filter(c -> c.name().startsWith(m.borjarMed()) && c.rangeKm() > 0)
                // Bara versionens egna annonser: modellsnittet kan vara en dyrare eller äldre version
                .filter(c -> beg.get(c.name()) != null && "version".equals(beg.get(c.name()).getNiva())
                        && beg.get(c.name()).getSnittKr() / 1000 <= budget)
                .max(Comparator.comparingInt(CarSpec::rangeKm))
                .ifPresent(c -> val.add(new Val(c, m.klass(), beg.get(c.name()).getSnittKr() / 1000)));
        }
        Comparator<Val> ordning = Comparator.comparingInt((Val v) -> -v.bil().rangeKm());
        if (behov == Behov.FAMILJ) ordning = Comparator.comparing((Val v) -> v.klass() != Klass.FAMILJEBIL).thenComparing(ordning);
        return val.stream().sorted(ordning).limit(MAX_BEGAGNADE)
                .map(v -> v.bil().name() + " (" + klassnamn(v.klass()) + "): ~" + v.tkr() + " tkr i snitt på Blocket, "
                        + rackvidd(v.bil()))
                .toList();
    }

    private static String klassnamn(Klass k) {
        return switch (k) { case SMABIL -> "småbil"; case KOMPAKT -> "kompakt"; case FAMILJEBIL -> "familjebil"; };
    }

    private static String rackvidd(CarSpec c) {
        return c.rangeKm() + " km WLTP (~" + Math.round(c.rangeKm() * 0.85) + " km i verkligheten), batteri "
                + tal(c.batteryKwh()) + " kWh";
    }

    private static boolean passar(Testad t, Behov behov) {
        boolean liten = t.klass().equals("Småbil") || t.klass().equals("Minibil");
        return switch (behov) { case FAMILJ -> !liten; case LITEN -> liten; case ALLMANT -> true; };
    }

    private static CarSpec spec(Testad t, List<CarSpec> cars) {
        return cars.stream().filter(c -> c.name().equals(t.bil())).findFirst().orElse(null);
    }

    private static int nypris(Testad t, List<CarSpec> cars) {
        if (t.prisKr() != null) return t.prisKr();
        CarSpec c = spec(t, cars);
        return c == null ? 0 : c.priceKr();
    }

    private static String nyRad(Testad t, List<CarSpec> cars) {
        CarSpec c = spec(t, cars);
        return t.visa() + " (" + t.klass().toLowerCase(Locale.ROOT) + "): ca " + nypris(t, cars) / 1000 + " tkr"
                + (c != null && c.rangeKm() > 0 ? ", " + rackvidd(c) : "");
    }

    private void tester(StringBuilder sb, List<CarSpec> cars, Map<String, EvBegagnatpris> beg) {
        List<Testad> medTest = testade.stream().filter(t -> !t.testad().isBlank()).toList();
        if (medTest.isEmpty()) return;
        sb.append("TESTADE ELBILAR (appens lista \"Bästa elbilarna just nu\". Testen gäller den nya bilen):\n");
        for (Testad t : medTest) {
            sb.append("  ").append(t.visa()).append(" (").append(t.klass().toLowerCase(Locale.ROOT)).append("): ")
              .append(t.betyg() != null ? tal(t.betyg()) + " av 5 hos " : "bra i test hos ")
              .append(t.kalla()).append(", ").append(t.testad()).append("\n");
        }
        sb.append("\n");
    }

    private void vardetapp(StringBuilder sb) {
        sb.append("UPPMÄTT VÄRDETAPP (hur mycket av nypriset som är kvar, högst procent håller värdet bäst):\n");
        varden.findAllByOrderByRetentionPctAsc().reversed().stream()
              .filter(v -> v.getRetentionPct() != null && v.getAdCount() != null && v.getAdCount() >= MIN_ANNONSER_VARDE)
              .forEach(v -> sb.append("  ").append(v.getModel()).append(", årsmodell ").append(v.getModelYear())
                      .append(" (").append(LocalDate.now().getYear() - v.getModelYear()).append(" år gammal): ")
                      .append(v.getRetentionPct()).append(" % kvar\n"));
        sb.append("Att en bil är dyrare begagnad betyder INTE att den håller värdet bättre. Saknas bilen i listan:"
                + " säg att appen inte har mätt den, och gissa inte vilken som håller värdet bäst.\n\n");
    }

    private static String tal(double v) {
        return v == Math.floor(v) ? String.valueOf((long) v) : String.valueOf(v).replace('.', ',');
    }
}
