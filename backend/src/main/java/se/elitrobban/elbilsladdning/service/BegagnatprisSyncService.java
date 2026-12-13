package se.elitrobban.elbilsladdning.service;

import tools.jackson.databind.JsonNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.EvBegagnatpris;
import se.elitrobban.elbilsladdning.repository.EvBegagnatprisRepository;
import se.elitrobban.elbilsladdning.scraper.BlocketUsedPriceClient;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Begagnatpriset från Blocket för varje bil i billistan, till appens jämförelsetabeller och chatten.
 *
 * <p><b>Bakgrund (2026-12-13).</b> Tabellerna "Räckvidd per 100 000 kr", "Snabbast DC-laddning"
 * och "Längst räckvidd" räknade på {@code ev_spec.price_kr}, ett europeiskt listpris omräknat
 * från euro en gång och aldrig uppdaterat: MG ZS EV stod på 300 tkr och Renault Zoe på 270 tkr.
 * Nu räknar de på genomsnittspriset för begagnade på Blocket.
 *
 * <p><b>Per version, inte bara per modell.</b> Blocket söks per modell ("Nissan Leaf"), men
 * billistan har versionerna (Leaf 24, 30, 40 och e+ 62 kWh), och de kostar olika. Varje annons
 * fördelas därför på de versioner den stämmer med ({@link #versionerFor}) — batteriet ur
 * versionstexten ("62 kWh Tekna"), räckvidden ur Blockets fält {@code driving_range} och
 * versionsnamnet ("Long Range", "GTX"). Har versionen minst {@link #MIN_ANNONSER} egna annonser
 * blir det dess pris; annars står modellens snitt, märkt {@code niva = "modell"}. För modeller med
 * flera versioner bläddras upp till {@link #MAX_SIDOR} sidor, så att varje version får underlag.
 *
 * <p><b>Hur.</b> En sökning per modell med paus emellan, så att Blocket inte får en skur. Bara
 * modeller med en saknad, gammal eller med äldre metod räknad rad hämtas, och raderna sparas
 * direkt: somnar instansen mitt i körningen fortsätter nästa uppvakning där den slutade.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class BegagnatprisSyncService {

    private static final Logger log = LoggerFactory.getLogger(BegagnatprisSyncService.class);

    /** En vecka: begagnatpriser rör sig över veckor, och synken körs varje måndag. */
    static final long FARSK_MS = 7L * 24 * 60 * 60 * 1000;
    /** Ett snitt på färre annonser än så visas inte — en ensam annons är inget marknadspris. */
    public static final int MIN_ANNONSER = 3;
    /** Så många misslyckade sökningar i följd betyder att Blocket inte svarar; försök nästa gång. */
    static final int MAX_FEL_I_FOLJD = 5;
    /** Sidor à 50 annonser för en modell med flera versioner. En version räcker en sida. */
    static final int MAX_SIDOR = 4;
    /** Räknemetoden. 2 = per version, 3 = med generationernas årsgränser (båda 2026-12-13). Rader med lägre metod hämtas om. */
    static final int METOD = 3;

    /**
     * Generationer som billistan skriver i namnet, med första årsmodellen. En annons för en äldre
     * årsmodell kan aldrig vara den generationen: före gränsen fick "Tesla Model 3 Performance
     * (Highland)" 280 tkr ur annonser för 2019–2023 års Performance, som säger samma ord och har
     * nästan samma räckvidd.
     */
    static final Map<String, Integer> GENERATION_FRAN = Map.of(
            "(highland)", 2024,      // Model 3 Highland, årsmodell 2024
            "(juniper", 2025,        // Model Y Juniper, även "(Juniper - Tesla 4680)"
            "(tu2025)", 2025);       // Renault Scenic efter uppdateringen 2025

    /** Första årsmodellen för versionen enligt namnet, eller null när namnet inte säger något. */
    static Integer forstaArsmodell(String namn) {
        String n = namn.toLowerCase();
        for (Map.Entry<String, Integer> e : GENERATION_FRAN.entrySet()) {
            if (n.contains(e.getKey())) return e.getValue();
        }
        return null;
    }

    private static boolean ratGeneration(JsonNode annons, CarSpec c) {
        Integer fran = forstaArsmodell(c.name());
        if (fran == null || !annons.path("year").isNumber()) return true;
        return annons.path("year").asInt(0) >= fran;
    }
    /** Batteri och räckvidd får skilja så mycket mellan annonsen och databasen (brutto/netto, WLTP-revisioner). */
    static final double TOLERANS = 0.10;

    private final BlocketUsedPriceClient blocket;
    private final CarSpecService carSpecService;
    private final EvBegagnatprisRepository repo;
    private final AtomicBoolean kor = new AtomicBoolean(false);
    /** Paus mellan Blocket-sökningar. Paketsynlig så att proven kan sätta 0. */
    long pausMs = 1_500;
    long sidpausMs = 700;

    public BegagnatprisSyncService(BlocketUsedPriceClient blocket, CarSpecService carSpecService,
                                   EvBegagnatprisRepository repo) {
        this.blocket = blocket;
        this.carSpecService = carSpecService;
        this.repo = repo;
    }

    /** Måndag 04:45 Stockholm, efter värdetappssynken 04:15. */
    @Scheduled(cron = "0 45 4 * * MON", zone = "Europe/Stockholm")
    public void veckovis() {
        synka();
    }

    /**
     * Även vid varje uppvakning, för på gratisnivån sover tjänsten oftast klockan 04:45. Bara
     * gamla eller saknade rader hämtas, så en uppvakning med färska priser kostar ingenting.
     * Bara på Render: tester och lokala körningar ska inte gå ut mot Blocket.
     */
    @EventListener(ApplicationReadyEvent.class)
    public void vidStart() {
        if (System.getenv("RENDER") == null) return;
        Thread.ofVirtual().name("begagnatpris-start").start(this::synka);
    }

    /** Hämtar de modeller där någon version saknar ett färskt pris. Returnerar antalet sparade bilar. */
    public int synka() {
        if (!kor.compareAndSet(false, true)) return 0;
        try {
            long nu = System.currentTimeMillis();
            Map<String, EvBegagnatpris> finns = repo.findAll().stream()
                    .collect(Collectors.toMap(EvBegagnatpris::getBil, p -> p, (a, b) -> a));
            List<CarSpec> bilar = carSpecService.getCars();
            // Rader för bilar som inte längre finns i listan tas bort — t.ex. "MG ZS EV" efter att
            // den döptes om till "MG ZS EV Long Range" (2026-12-13).
            Set<String> namn = bilar.stream().map(CarSpec::name).collect(Collectors.toSet());
            List<String> borta = finns.keySet().stream().filter(b -> !namn.contains(b)).toList();
            if (!borta.isEmpty() && !namn.isEmpty()) {
                repo.deleteAllById(borta);
                log.info("Begagnatpriser: {} rader för bilar som inte längre finns borttagna", borta.size());
            }
            Map<String, List<CarSpec>> perSokord = new LinkedHashMap<>();
            for (CarSpec c : bilar) {
                perSokord.computeIfAbsent(ElbilsmarknadService.sokord(c.name()), k -> new ArrayList<>()).add(c);
            }
            perSokord.values().removeIf(grupp -> grupp.stream().allMatch(c -> {
                EvBegagnatpris p = finns.get(c.name());
                return p != null && p.getMetod() >= METOD && nu - p.getHamtadMs() < FARSK_MS;
            }));
            if (perSokord.isEmpty()) return 0;
            log.info("Begagnatpriser: {} modeller att söka på Blocket", perSokord.size());

            int sparade = 0, felIFoljd = 0;
            boolean forsta = true;
            for (Map.Entry<String, List<CarSpec>> e : perSokord.entrySet()) {
                if (!forsta && !sov(pausMs)) break;
                forsta = false;
                List<CarSpec> grupp = e.getValue();
                List<JsonNode> nya = blocket.elbilsannonser(e.getKey(), BlocketUsedPriceClient.SALES_FORM_NY, 0);
                List<JsonNode> beg = hamtaBegagnade(e.getKey(), grupp.size() > 1 ? MAX_SIDOR : 1);
                if (nya == null || beg == null) {
                    if (++felIFoljd >= MAX_FEL_I_FOLJD) {
                        log.warn("Begagnatpriser: Blocket svarade inte {} gånger i följd — avbryter, nästa körning tar resten", felIFoljd);
                        break;
                    }
                    continue;
                }
                felIFoljd = 0;
                // Ett fel i en modell får inte stoppa resten: förut avbröt ett undantag hela
                // körningen, och varje omstart fastnade på samma modell.
                try {
                    List<EvBegagnatpris> rader = raknaGrupp(grupp, nya, beg, System.currentTimeMillis());
                    repo.saveAll(rader);
                    sparade += rader.size();
                } catch (RuntimeException ex) {
                    log.warn("Begagnatpriser: {} hoppades över — {}", e.getKey(), ex.toString());
                }
            }
            log.info("Begagnatpriser: {} bilar uppdaterade", sparade);
            return sparade;
        } finally {
            kor.set(false);
        }
    }

    /** Sidorna i följd tills en sida inte är full. Null om första sidan misslyckas. */
    private List<JsonNode> hamtaBegagnade(String sokord, int maxSidor) {
        List<JsonNode> alla = new ArrayList<>();
        Set<String> sedda = new LinkedHashSet<>();
        for (int sida = 0; sida < maxSidor; sida++) {
            if (sida > 0 && !sov(sidpausMs)) break;
            List<JsonNode> s = blocket.elbilsannonser(sokord, BlocketUsedPriceClient.SALES_FORM_BEGAGNAD, sida);
            if (s == null) return sida == 0 ? null : alla;
            for (JsonNode a : s) {
                // Samma annons kan dyka upp på två sidor när en ny läggs in medan vi bläddrar.
                String id = a.path("id").asString(a.path("ad_id").asString(""));
                if (id.isEmpty() || sedda.add(id)) alla.add(a);
            }
            if (s.size() < 50) break;
        }
        return alla;
    }

    /** Priset för varje version i en modell, ur samma annonser. Paketsynlig för proven. */
    static List<EvBegagnatpris> raknaGrupp(List<CarSpec> grupp, List<JsonNode> nya, List<JsonNode> beg, long tid) {
        List<EvBegagnatpris> rader = new ArrayList<>();
        for (CarSpec c : grupp) {
            List<JsonNode> mina = ElbilsmarknadService.begagnadeFor(c.name(), c.priceKr() > 0, nya, beg).stream()
                    .filter(a -> ratGeneration(a, c)).toList();
            List<JsonNode> version = grupp.size() == 1 ? mina : mina.stream()
                    .filter(a -> {
                        Set<String> v = versionerFor(a, grupp);
                        return v.contains(c.name()) && v.size() < grupp.size();
                    })
                    .toList();
            ElbilsmarknadService.Prisdel vp = ElbilsmarknadService.begagnadPrisdel(version);
            boolean egen = vp.antal() >= MIN_ANNONSER;
            ElbilsmarknadService.Prisdel p = egen ? vp : ElbilsmarknadService.begagnadPrisdel(mina);
            rader.add(new EvBegagnatpris(c.name(), p.antal(), p.snittKr(), p.medianKr(), p.billigastKr(),
                    p.arsmodellFran(), p.arsmodellTill(), tid, egen ? "version" : "modell", METOD));
        }
        return rader;
    }

    private static final Pattern KWH = Pattern.compile("(\\d{2,3}(?:[.,]\\d)?)\\s?kwh", Pattern.CASE_INSENSITIVE);
    /** Ord som inte skiljer versioner åt: enheter och tal (batteriet jämförs för sig). */
    private static final Set<String> BRUS = Set.of("kwh", "kw", "hk", "km", "ah");

    /**
     * De versioner i modellen som annonsen stämmer med, i tre steg som vart och ett bara smalnar av:
     * <ol>
     *   <li><b>Batteri</b> ur versionstexten ("Acenta 39kWh"): versionerna inom {@link #TOLERANS}.
     *       Stämmer ingen är annonsen en version som inte finns i listan (Leaf 75 kWh 2026), och den
     *       räknas inte för någon version.</li>
     *   <li><b>Räckvidd</b> ur {@code driving_range} (WLTP, km): de närmaste, om den bästa ligger
     *       inom toleransen. Ligger ingen nära struntar vi i signalen hellre än att gissa.</li>
     *   <li><b>Versionsnamn</b>: ord som bara vissa versioner har ("long", "performance", "gtx");
     *       versionerna med flest sådana ord i annonsens text vinner.</li>
     * </ol>
     * Utan någon signal blir svaret alla versioner, och annonsen räknas bara i modellens snitt.
     */
    static Set<String> versionerFor(JsonNode annons, List<CarSpec> versioner) {
        List<CarSpec> kand = new ArrayList<>(versioner);
        // Årsmodellen först: en 2021:a kan inte vara en Highland, hur väl orden än stämmer.
        kand.removeIf(c -> !ratGeneration(annons, c));
        if (kand.isEmpty()) return Set.of();
        String text = annons.path("model_specification").asString("");
        if ("undefined".equals(text)) text = "";

        Matcher m = KWH.matcher(text);
        if (m.find()) {
            double kwh = Double.parseDouble(m.group(1).replace(',', '.'));
            if (kwh >= 15 && kwh <= 250) {
                kand.removeIf(c -> c.batteryKwh() <= 0 || Math.abs(kwh - c.batteryKwh()) / c.batteryKwh() > TOLERANS);
                if (kand.isEmpty()) return Set.of();
            }
        }

        int rackvidd = rackvidd(annons);
        if (rackvidd > 0 && kand.size() > 1) {
            double bast = kand.stream().filter(c -> c.rangeKm() > 0)
                    .mapToDouble(c -> Math.abs(rackvidd - c.rangeKm()) / (double) c.rangeKm()).min().orElse(1);
            if (bast <= TOLERANS) {
                kand.removeIf(c -> c.rangeKm() <= 0 || Math.abs(rackvidd - c.rangeKm()) / (double) c.rangeKm() > bast + 0.03);
            }
        }

        if (kand.size() > 1 && !text.isBlank()) {
            String annonsNorm = " " + ElbilsmarknadService.norm(text) + " ";
            // INTE Set.of: den kastar på dubbletter, och annonser upprepar ord ("M Sport M").
            // Det stoppade hela första körningen 2026-12-13 efter BMW i3.
            Set<String> annonsOrd = new java.util.HashSet<>(Arrays.asList(annonsNorm.trim().split(" ")));
            Map<CarSpec, List<String>> ord = new LinkedHashMap<>();
            for (CarSpec c : kand) ord.put(c, Arrays.asList(ElbilsmarknadService.norm(c.name()).split(" ")));
            Set<String> gemensamma = new LinkedHashSet<>(ord.get(kand.get(0)));
            ord.values().forEach(gemensamma::retainAll);
            Map<CarSpec, Long> poang = new LinkedHashMap<>();
            for (CarSpec c : kand) {
                List<String> w = ord.get(c);
                long p = 0;
                for (int i = 0; i < w.size(); i++) {
                    String o = w.get(i);
                    if (gemensamma.contains(o) || BRUS.contains(o) || o.matches("\\d+")) continue;
                    // "Range" ensamt säger ingenting — "Standard Range" är inte "Long Range". Det
                    // räknas bara när ordet före står med (2026-12-13, MG ZS EV Long Range mot
                    // Blockets nyare Standard Range).
                    boolean traff = "range".equals(o) && i > 0
                            ? annonsNorm.contains(" " + w.get(i - 1) + " range ")
                            : annonsOrd.contains(o);
                    if (traff) p++;
                }
                poang.put(c, p);
            }
            long max = poang.values().stream().mapToLong(Long::longValue).max().orElse(0);
            if (max > 0) kand.removeIf(c -> poang.get(c) < max);
        }

        Set<String> ut = new LinkedHashSet<>();
        kand.forEach(c -> ut.add(c.name()));
        return ut;
    }

    private static int rackvidd(JsonNode annons) {
        JsonNode r = annons.path("driving_range");
        int v = r.isNumber() ? r.asInt(0) : r.isString() && r.asString("").matches("\\d+") ? Integer.parseInt(r.asString("")) : 0;
        return v >= 80 && v <= 1200 ? v : 0;
    }

    private static boolean sov(long ms) {
        if (ms <= 0) return true;
        try { Thread.sleep(ms); return true; } catch (InterruptedException e) { Thread.currentThread().interrupt(); return false; }
    }

    /** Priserna med tillräckligt underlag, per bilnamn — det appen visar. */
    public Map<String, EvBegagnatpris> visbara() {
        Map<String, EvBegagnatpris> ut = new LinkedHashMap<>();
        for (EvBegagnatpris p : repo.findAll()) {
            if (p.getAntal() >= MIN_ANNONSER && p.getSnittKr() != null) ut.put(p.getBil(), p);
        }
        return ut;
    }
}
