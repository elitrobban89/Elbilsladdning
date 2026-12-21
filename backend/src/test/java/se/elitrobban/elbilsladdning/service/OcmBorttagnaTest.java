package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.Test;
import se.elitrobban.elbilsladdning.model.StationDto;

import static org.assertj.core.api.Assertions.assertThat;

class OcmBorttagnaTest {

    private static StationDto st(String namn, String adress) {
        return new StationDto(namn, adress, 0.4, 57.49, 12.07, 22, 22, "Type 2 (AC)", "", "", null, 2, "1");
    }

    @Test
    void enBorttagenLaddareVisasInte() {
        assertThat(OcmService.borttagen(st("Kungsbacka Borgmästaregatan 6", "Borgmästaregatan 6, KUNGSBACKA"))).isTrue();
        assertThat(OcmService.borttagen(st("Kungsbacka Borgmästaregatan", ""))).isTrue();
    }

    @Test
    void sammaGatnamnIEnAnnanStadStarKvar() {
        assertThat(OcmService.borttagen(st("Borgmästaregatan 2", "Borgmästaregatan 2, Göteborg"))).isFalse();
        assertThat(OcmService.borttagen(st("Kungsmässan", "Kungsbacka"))).isFalse();
    }
}
