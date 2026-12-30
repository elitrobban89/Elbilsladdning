package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Laddpriser i Norge och Danmark. Texterna är hämtade ur Open Charge Map 2026-12-30.
 *
 * @author Robert Andersson Kopler
 */
class UtlandsPrisTest {

    @Test
    void landetsKronorRaknasOmTillSvenska() {
        assertThat(UtlandsPris.tillKr("5.9 kr/kWh", "NO", ValutaKurser.RESERV)).isEqualTo("~6,25 kr/kWh (5,90 norska kr)");
        assertThat(UtlandsPris.tillKr("3,59 kr./kWh", "DK", ValutaKurser.RESERV)).isEqualTo("~5,39 kr/kWh (3,59 danska kr)");
        assertThat(UtlandsPris.tillKr("DKK3.90/kWh", "DK", ValutaKurser.RESERV)).isEqualTo("~5,85 kr/kWh (3,90 danska kr)");
        assertThat(UtlandsPris.tillKr("0,45 EUR/kWh", "DK", ValutaKurser.RESERV)).isEqualTo("~5,05 kr/kWh (0,45 euro)");
    }

    @Test
    void ettPrisspannRaknasPaDetHogsta() {
        assertThat(UtlandsPris.tillKr("3,5-5,5 DKK", "DK", ValutaKurser.RESERV)).isEqualTo("~8,25 kr/kWh (3,50–5,50 danska kr)");
    }

    @Test
    void gratisArGratis() {
        assertThat(UtlandsPris.tillKr("Free", "DK", ValutaKurser.RESERV)).isEqualTo("Gratis");
    }

    @Test
    void detSomInteArEttPrisPerKwhBlirTomt() {
        for (String s : new String[] {null, "", "0", "0.00 jaarabonnement", "0.00 onbekend", "Membership or SMS",
                "DC50:10kr+2.5kr/min AC22: 10kr+1kr/min", "2 kr/min", "AC 4 kr DC 6 kr", "0 kr", "150 kr"})
            assertThat(UtlandsPris.tillKr(s, "NO", ValutaKurser.RESERV)).as("" + s).isEmpty();
    }
}
