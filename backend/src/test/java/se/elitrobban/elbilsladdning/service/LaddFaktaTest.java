package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.Test;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.StationDto;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Räknade laddfakta och kontrollen av AI-text mot dem.
 *
 * @author Robert Andersson Kopler
 */
class LaddFaktaTest {

    private static final CarSpec EX30 = new CarSpec("Volvo EX30", 11, 153, List.of("type2", "ccs"), 49, 344, 400_000);
    private static final CarSpec EX40 = new CarSpec("Volvo EX40", 11, 180, List.of("type2", "ccs"), 67, 480, 500_000);

    private static StationDto station(String namn, double kw, String typ) {
        return new StationDto(namn, "Adress", 1, 59, 18, kw, kw, typ, "Op", null, null, 2, "1");
    }

    private static final StationDto LANGSAM = station("Torget", 50, "CCS Combo 2 (DC)");
    private static final StationDto SNABB = station("Motorvägen", 150, "CCS Combo 2 (DC)");

    @Test
    void snabbladdningenFoljerSammaKurvaSomAppen() {
        assertThat(LaddFakta.dcMinuter(EX40, 20, 80)).isEqualTo(18);   // appen visar 18 min
    }

    @Test
    void laddboxenTarNastanFyraTimmarTillAttioProcent() {
        assertThat(LaddFakta.tid(LaddFakta.boxMinuter(EX30, 0, 80))).isEqualTo("3 tim 34 min");
    }

    @Test
    void faktumMedPahittadSiffraBytsMotEttRaknat() {
        assertThat(LaddFakta.godkantFaktum(EX30, "Sverige har fler än 200 000 laddpunkter."))
                .isEqualTo(LaddFakta.raknatFaktum(EX30));
    }

    @Test
    void faktumMedRaknadeSiffrorEllerUtanSiffrorBehalls() {
        for (String bra : List.of("Med 11 kW tar 0 till 80 % ungefär 3 tim 34 min.", "Kyla gör laddningen långsammare."))
            assertThat(LaddFakta.godkantFaktum(EX30, bra)).isEqualTo(bra);
    }

    @Test
    void okantBatteriGerIngaPahittadeFakta() {
        CarSpec okand = new CarSpec("Okänd", 11, 100, List.of("ccs"), 0, 400, 0);
        assertThat(LaddFakta.rader(okand)).isEmpty();
        assertThat(LaddFakta.raknatFaktum(okand)).isNull();
    }

    @Test
    void femtioAvHundrafemtiotreArInteNaraMax() {
        assertThat(LaddFakta.andelAvMax(EX30, LANGSAM)).isEqualTo(33);
        assertThat(LaddFakta.pastarFelMax(EX30, List.of(LANGSAM, SNABB),
                "Torget ger 50 kW, nära bilens maximala 153 kW.")).isTrue();
    }

    @Test
    void saktaPastaendetFarStaKvar() {
        assertThat(LaddFakta.pastarFelMax(EX30, List.of(LANGSAM, SNABB),
                "Motorvägen ger 150 kW, nära bilens maximala 153 kW.")).isFalse();
        assertThat(LaddFakta.pastarFelMax(EX30, List.of(LANGSAM),
                "Torget ger 50 kW, långt under bilens maximala effekt och inte nära max.")).isFalse();
        assertThat(LaddFakta.pastarFelMax(EX30, List.of(LANGSAM), "Torget ligger nära dig och kostar minst.")).isFalse();
    }

    @Test
    void acStationJamforsMedBilensAcMax() {
        assertThat(LaddFakta.andelAvMax(EX30, station("Laddstolpe", 11, "Type 2 (AC)"))).isEqualTo(100);
    }
}
