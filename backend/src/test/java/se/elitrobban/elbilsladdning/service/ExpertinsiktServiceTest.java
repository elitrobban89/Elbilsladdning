package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Expertinsikterna från CarAdvice vektorsökning: blocket byggs av träffarna, en kort följdfråga
 * får raden före som sammanhang, och ett fel ger tomt block som inte sparas.
 *
 * @author Robert Andersson Kopler
 */
class ExpertinsiktServiceTest {

    /** Byter nätanropet mot ett förbestämt svar och räknar anropen. */
    static class Fejk extends ExpertinsiktService {
        final List<String> fragor = new ArrayList<>();
        List<String> svar;

        Fejk(List<String> svar) {
            this.svar = svar;
        }

        @Override
        List<String> hamta(String q) {
            fragor.add(q);
            return svar;
        }
    }

    @Test
    void blocketListarTraffarnaMedInstruktion() {
        Fejk s = new Fejk(List.of("Kyla sänker räckvidden 20–30 %.", "Förvärm bilen på laddkabeln."));
        String block = s.block(List.of("tappar elbilen räckvidd när det är kallt ute?"));
        assertThat(block).startsWith("Bilexpertinsikter från CarAdvice")
                .contains("använd BARA om de faktiskt besvarar den")
                .contains("\n- Kyla sänker räckvidden 20–30 %.")
                .contains("\n- Förvärm bilen på laddkabeln.");
    }

    @Test
    void kortFoljdfragaFarRadenForeSomSammanhang() {
        assertThat(ExpertinsiktService.fraga(List.of("och i kyla då?", "Hur långt går en Kia EV6?")))
                .isEqualTo("Hur långt går en Kia EV6? och i kyla då?");
        String lang = "Vilken elbil passar en familj med två barn och hund?";
        assertThat(ExpertinsiktService.fraga(List.of(lang, "hej"))).isEqualTo(lang);
        assertThat(ExpertinsiktService.fraga(List.of())).isEmpty();
    }

    @Test
    void sammaFragaHamtasBaraEnGang() {
        Fejk s = new Fejk(List.of("En insikt."));
        s.block(List.of("Hur snabbt laddar en Tesla Model Y?"));
        s.block(List.of("hur snabbt laddar en tesla model y?"));
        assertThat(s.fragor).hasSize(1);
    }

    @Test
    void felGerTomtBlockOchSparasInte() {
        Fejk s = new Fejk(null);
        assertThat(s.block(List.of("Hur snabbt laddar en Tesla Model Y?"))).isEmpty();
        s.svar = List.of("Nu svarar CarAdvice.");
        assertThat(s.block(List.of("Hur snabbt laddar en Tesla Model Y?"))).contains("Nu svarar CarAdvice.");
        assertThat(s.fragor).hasSize(2);
    }

    @Test
    void forKortFragaSokerInteAlls() {
        Fejk s = new Fejk(List.of("x"));
        assertThat(s.block(List.of("hej"))).isEmpty();
        assertThat(s.fragor).isEmpty();
    }

    @Test
    void tolkaTarTexternaUtanDubbletterOchHogstFyra() {
        ExpertinsiktService s = new ExpertinsiktService();
        String body = """
                {"aktiv":true,"traffar":[
                  {"bil":"Kia EV6","drivmedel":"elbil","text":"A","likhet":0.7},
                  {"bil":"Kia EV6","drivmedel":"elbil","text":"A","likhet":0.69},
                  {"text":"B"},{"text":""},{"text":"C"},{"text":"D"},{"text":"E"}]}""";
        assertThat(s.tolka(body)).containsExactly("A", "B", "C", "D");
        assertThat(s.tolka("{\"aktiv\":false,\"traffar\":[]}")).isEmpty();
    }
}
