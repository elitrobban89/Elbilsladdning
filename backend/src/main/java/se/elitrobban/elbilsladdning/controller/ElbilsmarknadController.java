package se.elitrobban.elbilsladdning.controller;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import se.elitrobban.elbilsladdning.model.EvBegagnatpris;
import se.elitrobban.elbilsladdning.service.BegagnatprisSyncService;
import se.elitrobban.elbilsladdning.service.CarSpecService;
import se.elitrobban.elbilsladdning.service.ElbilsmarknadService;

import java.util.LinkedHashMap;
import java.util.concurrent.TimeUnit;
import org.springframework.http.CacheControl;
import java.util.Map;

/** @author Robert Andersson Kopler */
@RestController
@RequestMapping("/api")
public class ElbilsmarknadController {

    private final ElbilsmarknadService marknad;
    private final CarSpecService carSpecService;
    private final BegagnatprisSyncService begagnatpris;

    public ElbilsmarknadController(ElbilsmarknadService marknad, CarSpecService carSpecService,
                                   BegagnatprisSyncService begagnatpris) {
        this.marknad = marknad;
        this.carSpecService = carSpecService;
        this.begagnatpris = begagnatpris;
    }

    /**
     * Begagnatpriset för alla bilar på en gång, till jämförelsetabellerna: genomsnittet av
     * Blocket-annonserna, bara bilar med minst {@link BegagnatprisSyncService#MIN_ANNONSER}
     * annonser. Läses ur databasen — anropet går aldrig till Blocket.
     */
    @GetMapping("/car-market/begagnat")
    public ResponseEntity<Map<String, Object>> begagnat() {
        Map<String, Object> bilar = new LinkedHashMap<>();
        long senast = 0;
        for (EvBegagnatpris p : begagnatpris.visbara().values()) {
            Map<String, Object> rad = new LinkedHashMap<>();
            rad.put("snittKr", p.getSnittKr());
            rad.put("medianKr", p.getMedianKr());
            rad.put("antal", p.getAntal());
            rad.put("arsFran", p.getArsFran());
            rad.put("arsTill", p.getArsTill());
            rad.put("niva", p.getNiva() == null ? "modell" : p.getNiva());
            bilar.put(p.getBil(), rad);
            senast = Math.max(senast, p.getHamtadMs());
        }
        Map<String, Object> svar = new LinkedHashMap<>();
        svar.put("kalla", "Blocket — genomsnittspris för begagnade, högst 15 000 mil");
        svar.put("hamtad", senast);
        svar.put("bilar", bilar);
        return ResponseEntity.ok().cacheControl(CacheControl.maxAge(15, TimeUnit.MINUTES)).body(svar);
    }

    /**
     * Ny- och begagnatpris från Blocket för en bil ur billistan.
     *
     * <p><b>Bara namn som finns i billistan godtas.</b> Varje okänt namn hade varit två nya
     * Blocket-anrop förbi cachen, och listan sätter då ett tak på hur många det kan bli per dygn.
     */
    @GetMapping("/car-market")
    public ResponseEntity<?> carMarket(@RequestParam String car) {
        var spec = carSpecService.getCars().stream().filter(c -> c.name().equals(car)).findFirst();
        if (spec.isEmpty()) return ResponseEntity.badRequest().body(Map.of("error", "okänd bil"));

        // Utan pris i databasen säljs bilen inte längre ny — se ElbilsmarknadService.berakna.
        return marknad.forBil(car, spec.get().priceKr() > 0)
                .<ResponseEntity<?>>map(b -> {
                    Map<String, Object> svar = new LinkedHashMap<>();
                    svar.put("bil", b.bil());
                    svar.put("modell", b.modell());
                    svar.put("ny", b.ny());
                    svar.put("begagnad", b.begagnad());
                    svar.put("kalla", ElbilsmarknadService.KALLA);
                    svar.put("hamtad", b.hamtadMs());
                    return ResponseEntity.ok(svar);
                })
                .orElseGet(() -> ResponseEntity.status(502).body(Map.of("error", "Blocket svarade inte")));
    }
}
