package se.elitrobban.elbilsladdning.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.time.Duration;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Dagens kurser för norska och danska kronor och euro, från Riksbankens öppna API.
 *
 * <p>Hämtas när servern startar och sedan i bakgrunden när de är äldre än {@link #GILTIG}, så ingen
 * sökning väntar på Riksbanken. Ett schema duger inte: på gratisnivån sover servern mellan besöken.
 * Går hämtningen fel gäller de senaste kurserna, från början {@link #RESERV}.
 *
 * @author Robert Andersson Kopler
 */
@Service
public class ValutaKurser {

    private static final Logger log = LoggerFactory.getLogger(ValutaKurser.class);

    /** Kronor för en enhet av valutan. {@code datum} är bankdagen kurserna gäller. */
    public record Kurser(double nok, double dkk, double eur, String datum) {}

    static final Kurser RESERV = new Kurser(1.06, 1.50, 11.23, "2026-12-30");

    static final Duration GILTIG = Duration.ofHours(12);
    static final Duration NYTT_FORSOK = Duration.ofMinutes(30);

    private final String url;
    private final RestClient http = HttpTimeouts.restClient();
    private final AtomicBoolean hamtar = new AtomicBoolean();
    private volatile Kurser kurser = RESERV;
    private volatile long nastaHamtning;   // 0 = aldrig hämtat

    public ValutaKurser(@Value("${riksbank.url:https://api.riksbank.se/swea/v1/Observations/Latest/}") String url) {
        this.url = url;
    }

    @EventListener(ApplicationReadyEvent.class)
    void vidStart() {
        kurser();
    }

    /** Kurserna som gäller nu. Är de gamla hämtas nya i bakgrunden till nästa gång. */
    public Kurser kurser() {
        if (System.currentTimeMillis() >= nastaHamtning && hamtar.compareAndSet(false, true))
            Thread.ofVirtual().name("valutakurser").start(() -> {
                try { hamta(); } finally { hamtar.set(false); }
            });
        return kurser;
    }

    /** Alla tre eller ingen, så att kurserna alltid kommer från samma hämtning. */
    void hamta() {
        try {
            Map<?, ?> nok = las("SEKNOKPMI"), dkk = las("SEKDKKPMI"), eur = las("SEKEURPMI");
            kurser = new Kurser(rimlig(nok, RESERV.nok()), rimlig(dkk, RESERV.dkk()), rimlig(eur, RESERV.eur()),
                    String.valueOf(nok.get("date")));
            nastaHamtning = System.currentTimeMillis() + GILTIG.toMillis();
            log.info("Valutakurser från Riksbanken: {}", kurser);
        } catch (Exception e) {
            nastaHamtning = System.currentTimeMillis() + NYTT_FORSOK.toMillis();
            log.warn("Valutakurserna kunde inte hämtas ({}), behåller {}", e.toString(), kurser);
        }
    }

    private Map<?, ?> las(String serie) {
        return http.get().uri(url + serie).retrieve().body(Map.class);
    }

    /** En kurs långt från reserven är ett fel i källan, till exempel kronor per 100 enheter. */
    private static double rimlig(Map<?, ?> svar, double reserv) {
        double kurs = ((Number) svar.get("value")).doubleValue();
        if (kurs < reserv * 0.6 || kurs > reserv * 1.6) throw new IllegalStateException("orimlig kurs " + kurs);
        return kurs;
    }
}
