package se.elitrobban.elbilsladdning.service;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Kurserna mot en lokal server som svarar som Riksbanken.
 *
 * @author Robert Andersson Kopler
 */
class ValutaKurserTest {

    private final Map<String, String> svar = new ConcurrentHashMap<>(Map.of(
            "SEKNOKPMI", "1.12", "SEKDKKPMI", "1.61", "SEKEURPMI", "12.05"));
    private final AtomicInteger anrop = new AtomicInteger();
    private HttpServer server;
    private ValutaKurser valuta;

    @BeforeEach
    void starta() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", ex -> {
            anrop.incrementAndGet();
            String kurs = svar.get(ex.getRequestURI().getPath().substring(1));
            byte[] b = ("{\"date\":\"2027-02-01\",\"value\":" + kurs + "}").getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(kurs == null ? 500 : 200, b.length);
            ex.getResponseBody().write(b);
            ex.close();
        });
        server.start();
        valuta = new ValutaKurser("http://127.0.0.1:" + server.getAddress().getPort() + "/");
    }

    @AfterEach
    void stoppa() {
        server.stop(0);
    }

    @Test
    void nyaKurserHamtasIBakgrundenOchBaraEnGang() throws Exception {
        assertThat(valuta.kurser()).isEqualTo(ValutaKurser.RESERV);   // väntar inte på svaret
        for (int i = 0; i < 100 && valuta.kurser().equals(ValutaKurser.RESERV); i++) Thread.sleep(50);
        assertThat(valuta.kurser()).isEqualTo(new ValutaKurser.Kurser(1.12, 1.61, 12.05, "2027-02-01"));
        valuta.kurser();
        Thread.sleep(100);
        assertThat(anrop).hasValue(3);
        assertThat(UtlandsPris.tillKr("5 kr/kWh", "NO", valuta.kurser())).isEqualTo("~5,60 kr/kWh (5,00 norska kr)");
    }

    @Test
    void ettFelBehallerDeSenasteKurserna() {
        valuta.hamta();
        svar.remove("SEKEURPMI");
        svar.put("SEKNOKPMI", "1.20");
        valuta.hamta();
        assertThat(valuta.kurser().nok()).isEqualTo(1.12);   // aldrig hälften nya
    }

    @Test
    void orimligKursAnvandsInte() {
        svar.put("SEKNOKPMI", "105.7");   // per 100 norska kronor
        valuta.hamta();
        assertThat(valuta.kurser()).isEqualTo(ValutaKurser.RESERV);
    }
}
