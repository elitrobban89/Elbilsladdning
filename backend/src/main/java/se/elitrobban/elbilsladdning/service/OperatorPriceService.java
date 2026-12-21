package se.elitrobban.elbilsladdning.service;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Approximate DC prices per major Swedish charging network,
 * sourced from each operator's public pricing page (utan abonnemang/roaming).
 * Updated 2026-06-13. Always shown with a disclaimer to check the operator's app.
 *
 * <p><b>Uppdateras automatiskt sedan 2026-09-27.</b> Tabellen nedan är numera en RESERV. CarAdvice
 * nattrutin kontrollerar nätverkens egna prissidor och publicerar det den kunnat belägga på
 * {@code GET /api/laddpriser}; den här tjänsten hämtar det var sjätte timme och lägger det över
 * reserven. Förut stod priserna från juni kvar tills någon råkade ändra dem för hand.
 * Tre vakter: bara ett pris i kronor per kWh (eller "Gratis ..."), bara 1-15 kr/kWh, och aldrig
 * ett hopp på mer än {@value #MAX_ANDRING_PROCENT} % mot reserven - en felläsning ska inte kunna
 * göra IONITY gratis eller Lidl dyrast i landet. Svarar CarAdvice inte står förra listan kvar.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class OperatorPriceService {

    private static final Logger log = LoggerFactory.getLogger(OperatorPriceService.class);
    static final int MAX_ANDRING_PROCENT = 60;

    @Value("${caradvice.api.url:https://caradvice.onrender.com}")
    private String caradviceUrl = "https://caradvice.onrender.com";

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    private final ObjectMapper json = new ObjectMapper();

    /**
     * Priser för enskilda stationer från CarAdvice {@code GET /api/platspriser} (sedan 2026-12-21):
     * nyckel = en bit av stationens namn, värde = priset med datum, som "~5,23 kr/kWh · kollat
     * 21 dec 2026". De går före nätverkspriserna. Hos ChargeNode sätter varje platsägare sitt eget
     * pris, så ett nätverkspris vore en gissning; de här har Robert läst av själv. Räknas inte in i
     * riksgenomsnittet, eftersom de gäller en plats och inte ett nätverk.
     */
    private volatile LinkedHashMap<String, String> platser = new LinkedHashMap<>();

    /** Priserna som gäller just nu: reserven, med CarAdvice uppdateringar ovanpå. */
    private volatile LinkedHashMap<String, String> aktuella = new LinkedHashMap<>(PRICES);

    // Order matters — first matching entry wins (more specific names first)
    private static final LinkedHashMap<String, String> PRICES = new LinkedHashMap<>();

    static {
        PRICES.put("ionity",         "~6,96 kr/kWh");
        PRICES.put("allego",         "~6,50 kr/kWh");
        PRICES.put("eviny",          "~6,49 kr/kWh"); // eviny.se/se, "Snabbladdning" Sverige (2026-12-21, var 3,99)
        PRICES.put("nima",           "~5,99 kr/kWh");
        PRICES.put("northe",         "~5,20 kr/kWh");
        PRICES.put("hedin",          "~5,20 kr/kWh");
        PRICES.put("kungsbacka volvo","~6,35 kr/kWh");
        PRICES.put("tesla",          "~6,10 kr/kWh"); // Drop-In dagtid; priset beror på klockan, se TESLA_DROPIN (2026-12-21, var 4,50)
        PRICES.put("vattenfall",  "~5,95 kr/kWh"); // InCharge dagtaxa 06-24 (2026-12-21, var 3,49; natt 00-06 lägre)
        PRICES.put("incharge",    "~5,95 kr/kWh");
        PRICES.put("recharge",    "~6,49 kr/kWh"); // rechargeinfra.com/se/priser 2026-12-21, DC utan abonnemang (laddarna vid McDonald's)
        PRICES.put("circle k",    "~6,69 kr/kWh"); // circlek.se, Drop-In/kort DC (2026-12-21)
        PRICES.put("circlek",     "~6,69 kr/kWh");
        PRICES.put("bee",         "~3,29 kr/kWh");
        PRICES.put("mer",         "~6,24 kr/kWh");
        // Betalplattform utan eget publikt kWh-pris — baserat på Mer-DC 6 kr/kWh
        // via Easypark + 15 % serviceavgift (Small-planen). Tillagd 2026-07-15.
        PRICES.put("easypark",    "~6,90 kr/kWh");
        PRICES.put("e.on",        "~5,59 kr/kWh"); // E.ON Drive under 100 kW; 100-400 kW från 6,19 (priskoll 2026-11-30, var 4,75)
        PRICES.put("eon",         "~5,59 kr/kWh");
        PRICES.put("clever",      "~3,99 kr/kWh");
        PRICES.put("chargenode",            "~5,00 kr/kWh");
        PRICES.put("p-hus kungsgatan 6",    "~5,00 kr/kWh");
        PRICES.put("kungsmässan",           "~5,00 kr/kWh");
        PRICES.put("bissmarksgatan",        "~4,75 kr/kWh");
        PRICES.put("borgmästaregatan",      "~4,75 kr/kWh");
        PRICES.put("lidl",                "~5,80 kr/kWh"); // lidl.se 2026-10-05, DC utan app (var 2,99 sedan juni - för långt bort för 60 %-vakten)
        PRICES.put("ikea",                "Gratis (för kunder)");
        // Virta är en plattform: varje ägare (Atteviks, BRF:er, hotell) sätter sitt eget pris,
        // så ett tal här vore en gissning. Utan siffror räknas raden aldrig in i snittet.
        PRICES.put("virta",               "Ägaren sätter priset – se Virta-appen");
        PRICES.put("preem",               "~3,49 kr/kWh");
        PRICES.put("st1",                 "~5,54 kr/kWh"); // priskoll 2026-11-30, var 3,49
    }

    /** Hämtar nattrutinens belagda priser från CarAdvice. Första gången en minut efter uppstart. */
    @Scheduled(initialDelay = 60_000L, fixedRate = 6 * 3_600_000L)
    public void hamtaFranCarAdvice() {
        try {
            HttpRequest req = HttpRequest.newBuilder(URI.create(caradviceUrl + "/api/laddpriser"))
                    .timeout(Duration.ofSeconds(20)).GET().build();
            HttpResponse<String> svar = http.send(req, HttpResponse.BodyHandlers.ofString());
            if (svar.statusCode() != 200) throw new IllegalStateException("HTTP " + svar.statusCode());
            int n = tillampa(json.readTree(svar.body()).path("priser"));
            if (n > 0) log.info("Laddpriser: {} nätverk uppdaterade från CarAdvice", n);
        } catch (Exception e) {
            log.warn("Kunde inte hämta laddpriser från CarAdvice ({}), förra listan står kvar", e.getMessage());
        }
        try {
            HttpRequest req = HttpRequest.newBuilder(URI.create(caradviceUrl + "/api/platspriser"))
                    .timeout(Duration.ofSeconds(20)).GET().build();
            HttpResponse<String> svar = http.send(req, HttpResponse.BodyHandlers.ofString());
            if (svar.statusCode() != 200) throw new IllegalStateException("HTTP " + svar.statusCode());
            int n = tillampaPlatser(json.readTree(svar.body()).path("priser"));
            if (n > 0) log.info("Platspriser: {} stationer från CarAdvice", n);
        } catch (Exception e) {
            log.warn("Kunde inte hämta platspriser från CarAdvice ({}), förra listan står kvar", e.getMessage());
        }
    }

    private static final String[] MANAD = {"jan", "feb", "mars", "april", "maj", "juni", "juli", "aug", "sep", "okt", "nov", "dec"};

    /**
     * Platspriserna med datum i etiketten. Samma vakter som nätverkspriserna utom hoppvakten, som
     * inte har någon reserv att mäta mot. Ett pris äldre än CarAdvice gräns får "kan ha ändrats".
     *
     * @return antal platser som tillämpades
     */
    int tillampaPlatser(JsonNode priser) {
        LinkedHashMap<String, String> ny = new LinkedHashMap<>();
        for (JsonNode p : priser) {
            String plats = p.path("plats").asString("").trim().toLowerCase();
            String pris = p.path("pris").asString("").trim();
            String fel = plats.length() < 6 ? "för kort platsnamn" : fel(plats, pris);
            java.time.LocalDate datum;
            try {
                datum = java.time.LocalDate.parse(p.path("kontrollerad").asString(""));
            } catch (Exception e) {
                fel = "kontrollerad-datum";
                datum = null;
            }
            if (fel != null) {
                log.warn("Platspris för {} avvisat ({}): {}", plats, fel, pris);
                continue;
            }
            String etikett = pris + " · sett " + datum.getDayOfMonth() + " " + MANAD[datum.getMonthValue() - 1] + ", platsägaren ändrar priset"
                    + (p.path("gammal").asBoolean(false) ? " (gammal uppgift)" : "");
            ny.put(plats, etikett);
        }
        platser = ny;
        return ny.size();
    }

    /**
     * Lägger CarAdvice priser över reserven. Ett pris som inte klarar vakterna hoppas över och
     * loggas; resten gäller. Nycklar som inte finns i reserven läggs SIST, så de mer specifika
     * reservnycklarna fortsätter att matcha först.
     *
     * @return antal priser som tillämpades
     */
    int tillampa(JsonNode priser) {
        LinkedHashMap<String, String> ny = new LinkedHashMap<>(PRICES);
        int n = 0;
        for (JsonNode p : priser) {
            String nyckel = p.path("natverk").asString("").trim().toLowerCase();
            String pris = p.path("pris").asString("").trim();
            String fel = fel(nyckel, pris);
            if (fel != null) {
                log.warn("Laddpris för {} avvisat ({}): {}", nyckel, fel, pris);
                continue;
            }
            ny.put(nyckel, pris);
            n++;
        }
        aktuella = ny;
        return n;
    }

    /** @return skälet att avvisa priset, eller null */
    String fel(String nyckel, String pris) {
        if (nyckel.length() < 3) return "för kort nätverksnamn";
        if (pris.toLowerCase().startsWith("gratis")) return null;
        if (!pris.matches("~?\\d{1,2}([,.]\\d{1,2})? kr/kWh")) return "inte ett pris i kr/kWh";
        Double kr = parseKr(pris);
        if (kr == null || kr < 1.0 || kr > 15.0) return "utanför 1-15 kr/kWh";
        Double reserv = parseKr(PRICES.get(nyckel));
        if (reserv != null && Math.abs(kr - reserv) / reserv * 100 > MAX_ANDRING_PROCENT)
            return "hopp på mer än " + MAX_ANDRING_PROCENT + " % mot " + reserv;
        return null;
    }

    /**
     * Returns an approximate price by matching operator name, then station name as fallback.
     * Returns null if neither matches a known network.
     */
    public String getApproxPrice(String operator, String stationName) {
        String plats = platsPris(stationName);
        if (plats != null) return plats;
        String price = matchIn(operator);
        if (price == null) price = matchIn(stationName);
        if (price != null && price.equals(aktuella.get("tesla")) && arTesla(operator, stationName)) return teslaNu();
        return price;
    }

    /**
     * Tesla tar olika pris beroende på klockan (Supercharger, CCS, 250 kW; avläst av Robert 2026-12-21).
     * Rader: från timme, till timme, kr/kWh. Drop-In är utan medlemskap; Tesla Member kostar
     * {@value #TESLA_MEMBER_MANAD} kr/mån. Tesla sätter priset per station, så det här är ett exempel.
     * Nattrutinen kommer inte åt Teslas sida (botvägg).
     */
    static final double[][] TESLA_DROPIN = {{0, 9, 3.30}, {9, 20, 6.10}, {20, 24, 4.80}};
    static final double[][] TESLA_MEMBER = {{0, 9, 2.40}, {9, 20, 4.50}, {20, 24, 3.60}};
    static final int TESLA_MEMBER_MANAD = 125;
    private java.time.Clock klocka = java.time.Clock.system(java.time.ZoneId.of("Europe/Stockholm"));

    void sattKlocka(java.time.Clock klocka) {
        this.klocka = klocka;
    }

    private static boolean arTesla(String operator, String stationName) {
        return ((operator == null ? "" : operator) + " " + (stationName == null ? "" : stationName)).toLowerCase().contains("tesla");
    }

    private static String kr(double v) {
        return String.format(java.util.Locale.ROOT, "%.2f", v).replace('.', ',');
    }

    private static String tid(double[] r) {
        return String.format("%02d–%02d", (int) r[0], (int) r[1]);
    }

    /** Teslas pris just nu först (det är det appen räknar med), sedan de andra tiderna och Tesla Member. */
    String teslaNu() {
        int h = java.time.LocalTime.now(klocka).getHour();
        int nu = 0;
        for (int i = 0; i < TESLA_DROPIN.length; i++)
            if (h >= TESLA_DROPIN[i][0] && h < TESLA_DROPIN[i][1]) nu = i;
        StringBuilder sb = new StringBuilder("~" + kr(TESLA_DROPIN[nu][2]) + " kr/kWh kl " + tid(TESLA_DROPIN[nu]));
        for (int i = 0; i < TESLA_DROPIN.length; i++)
            if (i != nu) sb.append(" · kl ").append(tid(TESLA_DROPIN[i])).append(' ').append(kr(TESLA_DROPIN[i][2]));
        sb.append(" · Tesla Member ").append(kr(TESLA_MEMBER[nu][2])).append(" (+").append(TESLA_MEMBER_MANAD).append(" kr/mån)");
        return sb.toString();
    }

    private String platsPris(String stationName) {
        if (stationName == null || stationName.isBlank()) return null;
        String lower = stationName.toLowerCase();
        for (Map.Entry<String, String> e : platser.entrySet()) {
            if (lower.contains(e.getKey())) return e.getValue();
        }
        return null;
    }

    private String matchIn(String text) {
        if (text == null || text.isBlank()) return null;
        String lower = text.toLowerCase();
        // Skip generic OCM placeholder
        if (lower.contains("unknown operator")) return null;
        for (Map.Entry<String, String> e : aktuella.entrySet()) {
            if (lower.contains(e.getKey())) return e.getValue();
        }
        return null;
    }

    /**
     * Parses a price label like "~6,96 kr/kWh" to 6.96.
     * Returns null for non-numeric entries such as "Gratis (för kunder)".
     */
    public Double parseKr(String priceLabel) {
        if (priceLabel == null || priceLabel.isBlank()) return null;
        var m = java.util.regex.Pattern.compile("(\\d+[.,]?\\d*)").matcher(priceLabel);
        if (!m.find()) return null;
        return Double.parseDouble(m.group(1).replace(",", "."));
    }

    /**
     * Average kr/kWh across the table, rounded to 2 decimals. Alias keys for the
     * same network ("circle k"/"circlek", "e.on"/"eon") count once; free/non-numeric
     * entries are excluded.
     */
    /** Ett nätverk och dess riktpris — ytterligheterna i tabellen. */
    public record Ytterlighet(String natverk, double kr) {}

    /**
     * Billigaste respektive dyraste raden i tabellen.
     *
     * <p>Finns för faktakarusellen i webbappen: spridningen mellan nätverken är större än
     * spridningen mellan bilar, och det är den enda siffran vi själva äger och kan hålla
     * aktuell. Gratisrader och andra icke-numeriska värden räknas inte — "gratis" är inte
     * ett lägsta pris, det är en annan sorts uppgift.
     */
    public Ytterlighet billigast() { return ytterlighet(true); }

    public Ytterlighet dyrast() { return ytterlighet(false); }

    private Ytterlighet ytterlighet(boolean lagst) {
        Ytterlighet bast = null;
        for (Map.Entry<String, String> e : aktuella.entrySet()) {
            Double kr = parseKr(e.getValue());
            if (kr == null) continue;
            if (bast == null || (lagst ? kr < bast.kr() : kr > bast.kr())) {
                bast = new Ytterlighet(visningsnamn(e.getKey()), kr);
            }
        }
        return bast;
    }

    // Nycklarna är gemener för matchningen; de här skrivs inte som en versal plus resten.
    private static final Map<String, String> VISNINGSNAMN = Map.of(
            "e.on", "E.ON", "eon", "E.ON", "st1", "St1", "ikea", "IKEA",
            "incharge", "InCharge", "chargenode", "ChargeNode", "circlek", "Circle K");

    static String visningsnamn(String nyckel) {
        String fast = VISNINGSNAMN.get(nyckel);
        if (fast != null) return fast;
        StringBuilder sb = new StringBuilder();
        for (String ord : nyckel.split(" ")) {
            if (ord.isBlank()) continue;
            if (!sb.isEmpty()) sb.append(' ');
            sb.append(Character.toUpperCase(ord.charAt(0))).append(ord.substring(1));
        }
        return sb.toString();
    }

    public double nationalAverageKr() {
        var seen = new java.util.HashSet<String>();
        double sum = 0;
        int n = 0;
        for (Map.Entry<String, String> e : aktuella.entrySet()) {
            if (!seen.add(e.getKey().replaceAll("[^a-z0-9]", ""))) continue;
            Double kr = parseKr(e.getValue());
            if (kr == null) continue;
            sum += kr;
            n++;
        }
        return n == 0 ? 0 : Math.round(sum / n * 100.0) / 100.0;
    }
}
