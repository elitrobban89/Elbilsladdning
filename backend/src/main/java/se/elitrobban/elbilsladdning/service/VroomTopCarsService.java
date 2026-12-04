package se.elitrobban.elbilsladdning.service;

import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.parser.Parser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import se.elitrobban.elbilsladdning.model.VroomTopplistaSnapshot;
import se.elitrobban.elbilsladdning.repository.VroomTopplistaRepository;
import tools.jackson.databind.ObjectMapper;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Månadens tio mest registrerade elbilar i Sverige — siffrorna kommer från Vroom.
 *
 * <p><b>Varför flödet är YouTube och inte vroom.nu.</b> Vrooms egna kanaler ger marknaden i
 * AGGREGAT: pressreleasen "Bilmarknaden &lt;månad&gt;" skriver ut andelar och tillväxttal,
 * och modell-topplistan ligger i deras betalda tjänst. Kontrollerat 2026-09-17 mot både
 * pressrummet och {@code web.vroom.nu} — ordet "topplista" står där sex gånger, men varje
 * gång som en beskrivning av vad kunden får i verktyget, aldrig som en lista på sidan.
 * Studio Esse publicerar däremot listan i klartext varje månad med <b>Vroom som uttalad
 * källa</b>, och YouTubes kanalflöde bär hela videobeskrivningen i {@code media:description}.
 * Det är alltså Vrooms siffror, hämtade där de faktiskt går att läsa maskinellt.
 *
 * <p><b>Listan är elbilar, trots att källan skriver "personbilar".</b> Rubriken i appen säger
 * därför <i>elbilar</i>, och det är avgjort på bevis, inte på en gissning:
 *
 * <ul>
 *   <li><b>Det avgörande:</b> Sveriges faktiska storsäljare SAKNAS HELT. Volvo XC60, Toyota
 *       Yaris Cross och VW Golf finns inte på någon av de 25 platserna. En lista över alla
 *       personbilar utan XC60 är inte en lista över alla personbilar.</li>
 *   <li>Samtliga 25 rader är modeller som säljs som batterielbil, och flera av dem
 *       (EV2/EV3/EV5/EV9, ID.4/ID.7, EX30/EX40/EC40, iX1/iX3, Enyaq, MG4, bZ4X, Q4 e-tron,
 *       Renault 5, Polestar, Cupra Raval) finns inte ens i någon annan drivlina. Att
 *       Toyota skrivs som <i>C-HR+</i> och inte C-HR pekar åt samma håll: plusset ÄR
 *       elversionen.</li>
 *   <li>Storleken stämmer: en etta på 731 bilar kan inte vara en marknad på ~20 000 i
 *       månaden, och Vrooms egen augustirapport säger att elbilar stod för 46 % av
 *       nyregistreringarna.</li>
 * </ul>
 *
 * Skulle källan en månad börja blanda in förbränningsbilar blir rubriken fel, och det är den
 * enda vägen den kan bli fel: talen kommer aldrig härifrån utan alltid ur beskrivningen.
 * Kontrollen är billig — dyker XC60, Golf eller Yaris Cross upp i listan har innebörden
 * ändrats och rubriken måste följa med.
 *
 * <p>Hittas ingen post med en läsbar lista returneras en tom lista och frontenden ritar ingen
 * flik. <b>Ett misslyckande cachas aldrig</b> — samma linje som {@link VroomNewsService}.
 * Den senaste lyckade listan sparas däremot i databasen ({@link VroomTopplistaSnapshot}) och
 * visas när flödet inte svarar efter en omstart, i stället för ingen lista alls.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class VroomTopCarsService {

    private static final Logger log = LoggerFactory.getLogger(VroomTopCarsService.class);

    /** Studio Esses kanalflöde. Kanal-id:t är stabilt; @-namnet kan bytas när som helst. */
    @Value("${vroom.topcars.rss.url:https://www.youtube.com/feeds/videos.xml?channel_id=UCYYC16tUQxICZIfqrbfjPfw}")
    private String rssUrl;

    /** Så många rader visas. Källan ger 25; tio är vad en karusellruta rymmer läsbart. */
    static final int TOPP_ANTAL = 10;

    private static final Duration CACHE_TTL = Duration.ofHours(6);

    private static final String USER_AGENT =
            "Mozilla/5.0 (compatible; ElbilsladdningBot/1.0; +https://elbilsladdning.onrender.com)";

    /**
     * Rubrikraden, t.ex. "Topp 25 personbilar, Augusti 2026:". Antalet läses inte — vi tar
     * alltid de tio första raderna — men det måste STÅ där, annars är det en annan sorts video.
     */
    private static final Pattern RUBRIK = Pattern.compile(
            "Topp\\s+\\d+\\s+personbilar,\\s*([A-Za-zÅÄÖåäöé]+)\\s+(\\d{4})", Pattern.CASE_INSENSITIVE);

    /**
     * En rad: "1. EX40 (Volvo) — 731 st".
     *
     * <p>Tankstrecket är em-dash (U+2014) i dagens beskrivningar, men en beskrivning skrivs för
     * hand varje månad: en bindestreckstangent i stället för em-dash hade fällt hela listan.
     * Därför godtas {@code — – -} och alla tre sorters mellanslag runt talet, inklusive det
     * hårda (U+00A0) och det smala (U+202F) som ordbehandlare gärna smyger in.
     *
     * <p><b>Ingen radankare.</b> Mönstret satt först på {@code (?m)^} och matchade då ingenting
     * alls, för {@code Element.text()} plattar ut radbrytningar till mellanslag — hela listan
     * blev en enda rad. Texten läses nu med {@code wholeText()}, men ankaret är ändå borta:
     * kravet att modellnamnet följs av "(märke) — N st" är strängare än ett radbyte, och en
     * lista som en dag levereras utplattad ska fortfarande gå att läsa.
     */
    private static final Pattern RAD = Pattern.compile(
            "(\\d{1,2})\\.\\s*([^()\\r\\n]+?)\\s*\\(([^)]+)\\)\\s*[\\u2014\\u2013-]\\s*"
            + "([\\d\\s\\u00a0\\u202f]+?)\\s*st\\b");

    private static final String[] MANADER = {
            "januari", "februari", "mars", "april", "maj", "juni",
            "juli", "augusti", "september", "oktober", "november", "december"};

    private final HttpClient http = HttpClient.newBuilder()
            .followRedirects(HttpClient.Redirect.NORMAL)
            .connectTimeout(Duration.ofSeconds(10))
            .build();

    /**
     * Hur länge en lista ur databasen räcker innan flödet provas igen. Kortare än
     * {@link #CACHE_TTL}: den är en reserv, och flödet ska få chansen så fort det är uppe.
     */
    static final Duration RESERV_TTL = Duration.ofMinutes(30);

    private final VroomTopplistaRepository reserv;
    private final ObjectMapper json = new ObjectMapper();

    private volatile Topplista cache;
    private volatile long cachadVid;

    public VroomTopCarsService(VroomTopplistaRepository reserv) {
        this.reserv = reserv;
    }

    /**
     * En rad i topplistan. {@code antal} är nyregistreringar under perioden, eller {@code null}
     * när källan bara gav ordningen (se {@link #namnlista}) — ett påhittat tal är värre än inget.
     */
    public record Bil(int plats, String modell, String marke, Integer antal) {}

    /**
     * @param manad    "augusti 2026" eller "Q3 2026" — perioden siffrorna gäller, inte när de publicerades
     * @param kalla    "Vroom", som är där siffrorna kommer ifrån
     * @param sammanstalltAv den som publicerar listan, för hederlig attribution
     * @param lank     videon listan är hämtad ur
     * @param bilar    tio rader, plats 1 först (färre när källan bara räknade upp namn)
     * @param ingress  beskrivningens stycke om vem som sålde mest, eller {@code null}
     */
    public record Topplista(String manad, String kalla, String sammanstalltAv, String lank,
                            List<Bil> bilar, String ingress) {
        public Topplista(String manad, String kalla, String sammanstalltAv, String lank, List<Bil> bilar) {
            this(manad, kalla, sammanstalltAv, lank, bilar, null);
        }
    }

    private static final Topplista TOM = new Topplista(null, "Vroom", "Studio Esse", null, List.of());

    /** Senaste månadens topplista, ur cachen när den är färsk. */
    public Topplista senaste() {
        Topplista cachad = cache;
        if (cachad != null && System.currentTimeMillis() - cachadVid < CACHE_TTL.toMillis()) return cachad;
        try {
            Topplista fardig = parse(hamta());
            if (!fardig.bilar().isEmpty()) {
                cache = fardig;
                cachadVid = System.currentTimeMillis();
                if (!fardig.equals(cachad)) spara(fardig);
                return fardig;
            }
            log.warn("Hittade ingen läsbar topplista i kanalflödet");
        } catch (Exception e) {
            log.warn("Kunde inte hämta topplistan: {}", e.toString());
        }
        if (cachad != null) return cachad;
        Topplista sparad = lasSparad();
        if (sparad == null) return TOM;
        // Reserven cachas, men kort: annars provas flödet på varje anrop medan det är nere.
        cache = sparad;
        cachadVid = System.currentTimeMillis() - CACHE_TTL.toMillis() + RESERV_TTL.toMillis();
        return sparad;
    }

    /** Skriver listan till reservraden. Ett databasfel loggas men fäller aldrig svaret. */
    private void spara(Topplista lista) {
        try {
            reserv.save(new VroomTopplistaSnapshot(json.writeValueAsString(lista), Instant.now()));
        } catch (Exception e) {
            log.warn("Kunde inte spara topplistan som reserv: {}", e.toString());
        }
    }

    /** Senast sparade listan, eller {@code null} om ingen finns eller den inte går att läsa. */
    private Topplista lasSparad() {
        try {
            return reserv.findById(VroomTopplistaSnapshot.ENDA_ID)
                    .map(rad -> {
                        log.info("Visar topplistan sparad {} — kanalflödet svarar inte", rad.getSparadVid());
                        return json.readValue(rad.getJson(), Topplista.class);
                    })
                    .orElse(null);
        } catch (Exception e) {
            log.warn("Kunde inte läsa den sparade topplistan: {}", e.toString());
            return null;
        }
    }

    String hamta() throws Exception {
        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(rssUrl))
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
     * Kanalflödet till topplista. Posterna gås igenom i flödets ordning (nyast först) och den
     * FÖRSTA som bär en läsbar lista vinner — kanalen publicerar också bilnyheter och tester,
     * och de saknar rubrikraden.
     *
     * <p>Den nyaste videon vinner även när den bara har {@link #namnlista en uppräkning utan
     * antal}. Kvartalsvideon för Q3 2026 (2026-10-10) skrev ingen "Topp 25"-lista i beskrivningen,
     * och då visade appen augustis siffror en hel månad efter att september redovisats. Rätt
     * ordning utan antal är nyare kunskap än förra månadens fulla tabell.
     */
    static Topplista parse(String xml) {
        Document doc = Jsoup.parse(xml, "", Parser.xmlParser());
        for (Element entry : doc.select("entry")) {
            Element beskrivning = entry.selectFirst("media|description");
            if (beskrivning == null) continue;
            String text = beskrivning.wholeText();
            Element lank = entry.selectFirst("link");
            String href = lank == null ? null : lank.attr("href");
            Matcher rubrik = RUBRIK.matcher(text);
            if (rubrik.find()) {
                List<Bil> bilar = rader(text);
                if (bilar.size() >= TOPP_ANTAL) {   // halv lista är ingen lista
                    varnaOmListanByttInnebord(bilar);
                    return new Topplista(
                            manadsEtikett(rubrik.group(1), rubrik.group(2)),
                            "Vroom", "Studio Esse", href,
                            List.copyOf(bilar.subList(0, TOPP_ANTAL)), ingress(text));
                }
            }
            Element titel = entry.selectFirst("title");
            Topplista namn = namnlista(titel == null ? "" : titel.text(), text, href);
            if (namn != null) return namn;
            Topplista tre = treIBeskrivningen(text, href);
            if (tre != null) return tre;
            Topplista berattad = ettaOchTvaaIBeskrivningen(titel == null ? "" : titel.text(), text, href);
            if (berattad != null) return berattad;
        }
        return TOM;
    }

    /** "… i november 2026" — perioden i titeln ("Mest sålda elbilarna i november 2026: …") eller i texten. */
    private static final Pattern MANAD_OCH_AR = Pattern.compile("(?iu)\\bi\\s+(\\p{L}+)\\s+(20\\d{2})\\b");

    /** Ett namn inom en mening: punkt bara när den inte avslutar meningen ("VW ID.7"), aldrig komma. */
    private static final String NAMN = "((?:[^.,\\r\\n]|\\.(?!\\s))+?)";
    private static final String ANTAL = "(\\d[\\d\\u00a0\\u202f]*(?:\\s\\d{3})*)";

    /** "Volvo EX40 är fortsatt etta med 922 sålda bilar" — i början av en mening. */
    private static final Pattern ETTA = Pattern.compile(
            "(?imu)(?:^|(?<=[.!?])\\s+)" + NAMN + "\\s+är\\s+(?:fortsatt\\s+|nu\\s+|åter\\s+)?etta\\s+med\\s+"
            + ANTAL + "\\s+(?:sålda\\s+)?bilar");

    /** "…, men Tesla Model Y knappar in med 703 (+70,6 %)" — tvåan, direkt efter ettan. */
    private static final Pattern TVAA = Pattern.compile(
            "(?iu)\\G[^.\\r\\n]*?,\\s+(?:men|och|medan)\\s+" + NAMN
            + "\\s+(?:knappar\\s+in|är\\s+tvåa|följer|kommer\\s+tvåa)\\s+med\\s+" + ANTAL + "\\b");

    /** "Bakom dem ligger Volvo EX30, nya Volvo EX60 och BMW iX3." */
    private static final Pattern BAKOM = Pattern.compile(
            "(?iu)Bakom\\s+(?:dem|dessa|dom)\\s+(?:ligger|kommer|följer)\\s+((?:[^.\\r\\n]|\\.(?!\\s))+)\\.(?:\\s|$)");

    /**
     * Reservvägen för novembervideon 2026-12-03: ingen lista och ingen "Mest sålda elbil i … var"-mening,
     * bara löptext — "Volvo EX40 är fortsatt etta med 922 sålda bilar, men Tesla Model Y knappar in med
     * 703 (+70,6 %). Bakom dem ligger Volvo EX30, nya Volvo EX60 och BMW iX3." Appen låg då kvar på
     * oktober. Ettan krävs med antal, plus en period (titeln först) och minst tre bilar; tvåan får
     * sitt antal bara när texten säger det, de övriga {@code null}.
     */
    static Topplista ettaOchTvaaIBeskrivningen(String titel, String text, String lank) {
        Matcher etta = ETTA.matcher(text);
        if (!etta.find()) return null;
        String period = period(titel);
        if (period == null) period = period(text);
        if (period == null) return null;

        List<Bil> bilar = new ArrayList<>();
        Bil forsta = bilUrNamn(1, etta.group(1).trim());
        if (forsta == null) return null;
        bilar.add(new Bil(1, forsta.modell(), forsta.marke(), antal(etta.group(2))));

        Matcher tvaa = TVAA.matcher(text);
        tvaa.region(etta.end(), text.length());
        if (tvaa.find()) {
            Bil andra = bilUrNamn(2, tvaa.group(1).trim());
            if (andra == null) return null;
            bilar.add(new Bil(2, andra.modell(), andra.marke(), antal(tvaa.group(2))));
        }

        Matcher bakom = BAKOM.matcher(text);
        if (bakom.find(etta.end())) {
            for (String del : bakom.group(1).split("\\s*,\\s*|\\s+och\\s+")) {
                String namn = del.trim().replaceFirst("(?iu)^(?:den\\s+)?nya\\s+", "");
                Bil bil = bilUrNamn(bilar.size() + 1, namn);
                if (bil == null) return null;   // ett namn vi inte förstår — hellre ingen lista än en skev
                bilar.add(bil);
            }
        }
        if (bilar.size() < 3) return null;
        if (bilar.size() > TOPP_ANTAL) bilar = bilar.subList(0, TOPP_ANTAL);
        varnaOmListanByttInnebord(bilar);
        return new Topplista(period, "Vroom", "Studio Esse", lank, List.copyOf(bilar), ingress(text));
    }

    /** Första "i <månad> <år>" med ett riktigt månadsnamn, som etikett — annars {@code null}. */
    private static String period(String s) {
        Matcher m = MANAD_OCH_AR.matcher(s);
        while (m.find()) {
            if (List.of(MANADER).contains(m.group(1).toLowerCase(Locale.ROOT))) return manadsEtikett(m.group(1), m.group(2));
        }
        return null;
    }

    private static int antal(String s) {
        return Integer.parseInt(s.replaceAll("[\\s\\u00a0\\u202f]", ""));
    }

    /**
     * "Mest sålda elbil i oktober 2026 var Volvo EX40 med 909 bilar. Tvåa var Volvo EX30 och trea
     * BMW iX3." Hela meningen krävs, med månad och år: en bilnyhet kan säga "mest såld" utan att
     * vara månadens försäljning. Punkten måste följas av mellanslag eller slut, annars bryter
     * "VW ID.7" meningen mitt i modellnamnet.
     */
    private static final Pattern TRE_I_TEXT = Pattern.compile(
            "(?iu)Mest\\s+sålda\\s+elbil\\s+i\\s+(\\p{L}+)\\s+(20\\d{2})\\s+var\\s+([^\\r\\n]+?)\\s+med\\s+"
            + "(\\d[\\d\\s\\u00a0\\u202f]*?)\\s+bilar\\.\\s+Tvåa\\s+var\\s+([^\\r\\n]+?)\\s+och\\s+trea\\s+"
            + "([^\\r\\n]+?)\\.(?:\\s|$)");

    /**
     * Reservvägen när beskrivningen bara berättar: oktobervideon 2026-11-04 hade ingen lista alls,
     * bara de tre första i löptext, och hela listan låg i själva videon. Då visade appen Q3 fast
     * oktober var redovisad. Tre rätta rader för rätt månad är nyare kunskap än en äldre lista.
     * Antalet finns bara för ettan, så tvåan och trean får {@code null} i stället för ett påhittat tal.
     */
    static Topplista treIBeskrivningen(String text, String lank) {
        Matcher m = TRE_I_TEXT.matcher(text);
        if (!m.find() || !List.of(MANADER).contains(m.group(1).toLowerCase(Locale.ROOT))) return null;
        Bil etta = bilUrNamn(1, m.group(3).trim());
        Bil tvaa = bilUrNamn(2, m.group(5).trim());
        Bil trea = bilUrNamn(3, m.group(6).trim());
        if (etta == null || tvaa == null || trea == null) return null;
        int antal = Integer.parseInt(m.group(4).replaceAll("[\\s\\u00a0\\u202f]", ""));
        List<Bil> bilar = List.of(new Bil(1, etta.modell(), etta.marke(), antal), tvaa, trea);
        varnaOmListanByttInnebord(bilar);
        return new Topplista(manadsEtikett(m.group(1), m.group(2)), "Vroom", "Studio Esse", lank, bilar, ingress(text));
    }

    /** "Topp 10: Volvo EX40, Tesla Model Y, …" — en uppräkning med kolon, inte "Topp 25 personbilar,". */
    private static final Pattern NAMNRAD = Pattern.compile("(?iu)Topp\\s+\\d+\\s*:\\s*([^\\r\\n]+)");

    /** "Q3 2026" i titeln eller beskrivningen. Utan period vet vi inte vad listan gäller, och då avstår vi. */
    private static final Pattern KVARTAL = Pattern.compile("\\bQ([1-4])\\s*(20\\d{2})\\b");

    /** Så få namn måste uppräkningen ha för att räknas som en topplista och inte en bisats. */
    static final int MINSTA_NAMN = 5;

    /**
     * Märken i två ord, och förkortningar källan skriver i stället för hela märket. Allt annat
     * läses som "första ordet är märket" — det håller för alla 25 rader i augustilistan.
     */
    private static final List<String> MARKEN_I_TVA_ORD = List.of("Mercedes-Benz", "Lynk & Co", "Alfa Romeo", "Land Rover");
    private static final java.util.Map<String, String> MARKESFORKORTNINGAR = java.util.Map.of(
            "VW", "Volkswagen", "Mercedes", "Mercedes-Benz");

    /**
     * Reservvägen: en uppräkning av namn i ordning, utan antal. Kräver både raden "Topp N:" och
     * en kvartalsperiod — utan perioden kunde en ren nyhetsvideo med en lista över något annat
     * ("Topp 5: billigaste elbilarna") slinka in som månadens försäljning.
     */
    static Topplista namnlista(String titel, String text, String lank) {
        Matcher rad = NAMNRAD.matcher(text);
        if (!rad.find()) return null;
        Matcher period = KVARTAL.matcher(titel);
        if (!period.find()) {
            period = KVARTAL.matcher(text);
            if (!period.find()) return null;
        }
        String upprakning = rad.group(1).trim()
                .replaceAll("(?iu)[\\s,]*(och|m\\.?fl\\.?)\\s+(fler|andra)\\.?$", "")
                .replaceAll("(?iu)\\s+m\\.?\\s?fl\\.?$", "")
                .replaceAll("[.\\s]+$", "");
        List<Bil> bilar = new ArrayList<>();
        for (String del : upprakning.split("\\s*,\\s*|\\s+och\\s+")) {
            Bil bil = bilUrNamn(bilar.size() + 1, del.trim());
            if (bil == null) return null;   // ett namn vi inte förstår — hellre ingen lista än en skev
            bilar.add(bil);
        }
        if (bilar.size() < MINSTA_NAMN) return null;
        if (bilar.size() > TOPP_ANTAL) bilar = bilar.subList(0, TOPP_ANTAL);
        varnaOmListanByttInnebord(bilar);
        return new Topplista("Q" + period.group(1) + " " + period.group(2),
                "Vroom", "Studio Esse", lank, List.copyOf(bilar), ingress(text));
    }

    /** "Tesla Model Y" blir Model Y (Tesla), "VW ID.7" blir ID.7 (Volkswagen). */
    static Bil bilUrNamn(int plats, String namn) {
        if (namn.isBlank()) return null;
        for (String marke : MARKEN_I_TVA_ORD) {
            if (namn.regionMatches(true, 0, marke + " ", 0, marke.length() + 1)) {
                return new Bil(plats, namn.substring(marke.length()).trim(), marke, null);
            }
        }
        int mellanslag = namn.indexOf(' ');
        if (mellanslag < 0) return null;   // bara ett ord: märke eller modell, vi vet inte vilket
        String marke = namn.substring(0, mellanslag);
        return new Bil(plats, namn.substring(mellanslag + 1).trim(),
                MARKESFORKORTNINGAR.getOrDefault(marke, marke), null);
    }

    /** Taket på ingressen: ett stycke, inte hela beskrivningen. */
    static final int INGRESS_TAK = 420;

    /** Där videons presentatör börjar tala om sig själv: "Jag tittar också på ...". Det hör inte hemma i appen. */
    private static final Pattern EGNA_ORD = Pattern.compile("(?<=[.!?])\\s+(?:Jag|Vi|Dessutom)\\s");

    /**
     * Stycket i beskrivningen som säger vem som sålde mest ("Tesla Model Y blev septembers mest
     * sålda bil…"). Det är just det en namnlista utan antal inte kan säga själv. Stycken som
     * innehåller själva listan eller en länk hoppas över.
     */
    static String ingress(String text) {
        for (String stycke : text.split("\\R\\s*\\R")) {
            String s = stycke.strip().replaceAll("\\s+", " ");
            if (!s.matches("(?iu).*mest\\s+sål.*")) continue;
            if (s.matches("(?iu).*(topp\\s+\\d|https?://).*")) continue;
            Matcher egna = EGNA_ORD.matcher(s);
            if (egna.find()) s = s.substring(0, egna.start());
            return s.length() <= INGRESS_TAK ? s : s.substring(0, s.lastIndexOf(' ', INGRESS_TAK)) + " …";
        }
        return null;
    }

    /**
     * Modeller som INTE finns som batterielbil. Dyker någon av dem upp i listan har källan
     * slutat mena elbilar, och då är appens rubrik ("Mest registrerade elbilarna") fel.
     *
     * <p>Urvalet är Sveriges faktiska storsäljare utan BEV-version — det är just deras
     * FRÅNVARO som bevisar att dagens lista är elbilar. XC60 finns som laddhybrid men inte
     * som elbil, Golf som allt utom elbil (e-Golf heter e-Golf), Yaris Cross som hybrid.
     */
    private static final List<String> EJ_ELBILSMODELLER = List.of("xc60", "golf", "yaris cross");

    /**
     * Loggar när listans innebörd verkar ha ändrats. <b>Bara en varning</b> — raderna är
     * fortfarande riktiga siffror, och att tiga om dem vore värre än en felaktig rubrik.
     * Vakten finns för att frågan ska nå en människa, inte för att fälla ett svar.
     */
    static void varnaOmListanByttInnebord(List<Bil> bilar) {
        List<String> fynd = bilar.stream()
                .filter(b -> EJ_ELBILSMODELLER.stream()
                        .anyMatch(m -> b.modell().toLowerCase(Locale.ROOT).equals(m)))
                .map(Bil::modell)
                .toList();
        if (!fynd.isEmpty())
            log.warn("Topplistan innehåller {} — modeller som inte finns som elbil. Källan kan ha "
                    + "bytt fran elbilar till alla personbilar; rubriken i appen sager 'elbilar'.",
                    String.join(", ", fynd));
    }

    /** Raderna i beskrivningen, i den ordning de står. Platsnumret läses ur texten, inte ur index. */
    static List<Bil> rader(String text) {
        List<Bil> bilar = new ArrayList<>();
        Matcher m = RAD.matcher(text);
        while (m.find()) {
            int antal;
            try {
                antal = Integer.parseInt(m.group(4).replaceAll("[\\s\\u00a0\\u202f]", ""));
            } catch (NumberFormatException e) {
                continue;
            }
            bilar.add(new Bil(Integer.parseInt(m.group(1)), m.group(2).trim(), m.group(3).trim(), antal));
        }
        return bilar;
    }

    /**
     * "Augusti" + "2026" blir "augusti 2026". Månadsnamnet normaliseras mot vår egen lista i
     * stället för att skrivas av: källan har skrivit både "Augusti" och "augusti", och en
     * rubrik som byter versal mellan månaderna ser ut som ett fel i appen.
     */
    static String manadsEtikett(String manad, String ar) {
        String lower = manad.toLowerCase(Locale.ROOT);
        for (String m : MANADER) if (m.equals(lower)) return m + " " + ar;
        return lower + " " + ar;
    }
}
