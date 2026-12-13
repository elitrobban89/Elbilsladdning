package se.elitrobban.elbilsladdning.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.EvBegagnatpris;
import se.elitrobban.elbilsladdning.repository.EvBegagnatprisRepository;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Collectors;

/**
 * Begagnatpriset från Blocket för varje bil i billistan, till appens jämförelsetabeller.
 *
 * <p><b>Bakgrund (2026-12-13).</b> Tabellerna "Räckvidd per 100 000 kr", "Snabbast DC-laddning"
 * och "Längst räckvidd" räknade på {@code ev_spec.price_kr}, ett europeiskt listpris omräknat
 * från euro en gång och aldrig uppdaterat: MG ZS EV stod på 300 tkr och Renault Zoe på 270 tkr,
 * medan begagnade låg på ~155 tkr på Blocket. Nu räknar de på genomsnittspriset för begagnade.
 *
 * <p><b>Hur.</b> Bilar med samma sökord (alla versioner av "Volkswagen ID.4") delar en sökning:
 * den första hämtas via {@link ElbilsmarknadService#forBil}, syskonen räknas ur dess cache.
 * Paus mellan sökningarna så att Blocket inte får en skur. Bara bilar vars rad saknas eller är
 * äldre än {@link #FARSK_MS} hämtas, och varje rad sparas direkt: somnar instansen mitt i
 * körningen fortsätter nästa uppvakning där den slutade.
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

    private final ElbilsmarknadService marknad;
    private final CarSpecService carSpecService;
    private final EvBegagnatprisRepository repo;
    private final AtomicBoolean kor = new AtomicBoolean(false);
    /** Paus mellan Blocket-sökningar. Paketsynlig så att proven kan sätta 0. */
    long pausMs = 1_500;

    public BegagnatprisSyncService(ElbilsmarknadService marknad, CarSpecService carSpecService,
                                   EvBegagnatprisRepository repo) {
        this.marknad = marknad;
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

    /** Hämtar de bilar som saknar ett färskt pris. Returnerar antalet hämtade bilar. */
    public int synka() {
        if (!kor.compareAndSet(false, true)) return 0;
        try {
            long nu = System.currentTimeMillis();
            Map<String, EvBegagnatpris> finns = repo.findAll().stream()
                    .collect(Collectors.toMap(EvBegagnatpris::getBil, p -> p, (a, b) -> a));
            Map<String, List<CarSpec>> perSokord = new LinkedHashMap<>();
            for (CarSpec c : carSpecService.getCars()) {
                EvBegagnatpris p = finns.get(c.name());
                if (p != null && nu - p.getHamtadMs() < FARSK_MS) continue;
                perSokord.computeIfAbsent(ElbilsmarknadService.sokord(c.name()), k -> new ArrayList<>()).add(c);
            }
            if (perSokord.isEmpty()) return 0;
            log.info("Begagnatpriser: {} sökningar mot Blocket", perSokord.size());

            int hamtade = 0, felIFoljd = 0;
            boolean forsta = true;
            for (List<CarSpec> grupp : perSokord.values()) {
                if (!forsta && pausMs > 0) {
                    try { Thread.sleep(pausMs); } catch (InterruptedException e) { Thread.currentThread().interrupt(); break; }
                }
                forsta = false;
                CarSpec forstaBil = grupp.get(0);
                Optional<ElbilsmarknadService.Marknadsbild> bild = marknad.forBil(forstaBil.name(), forstaBil.priceKr() > 0);
                if (bild.isEmpty()) {
                    if (++felIFoljd >= MAX_FEL_I_FOLJD) {
                        log.warn("Begagnatpriser: Blocket svarade inte {} gånger i följd — avbryter, nästa körning tar resten", felIFoljd);
                        break;
                    }
                    continue;
                }
                felIFoljd = 0;
                List<EvBegagnatpris> rader = new ArrayList<>();
                for (CarSpec c : grupp) {
                    // Syskonen ur cachen: samma annonser, men generationsdelningen beror på bilen.
                    Optional<ElbilsmarknadService.Marknadsbild> b = c == forstaBil ? bild : marknad.cachad(c.name(), c.priceKr() > 0);
                    if (b.isEmpty()) continue;
                    ElbilsmarknadService.Prisdel beg = b.get().begagnad();
                    rader.add(new EvBegagnatpris(c.name(), beg.antal(), beg.snittKr(), beg.medianKr(),
                            beg.billigastKr(), beg.arsmodellFran(), beg.arsmodellTill(), b.get().hamtadMs()));
                }
                repo.saveAll(rader);
                hamtade += rader.size();
            }
            log.info("Begagnatpriser: {} bilar uppdaterade", hamtade);
            return hamtade;
        } finally {
            kor.set(false);
        }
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
