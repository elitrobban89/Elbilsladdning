package se.elitrobban.elbilsladdning.service;

import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.StationDto;

import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Räknade fakta om bilens laddning, och kontroller av AI-text mot dem.
 *
 * <p>Språkmodellen skrev 2026-12-19 att 50 kW är "nära bilens maximala 153 kW" och att en
 * Volvo EX30 laddar 0–80 % på 1,5–2 timmar med 11 kW (det tar nästan 4). Båda går att räkna
 * ut. Därför räknar koden, modellen formulerar, och text som säger emot byts ut.
 *
 * @author Robert Andersson Kopler
 */
final class LaddFakta {

    private LaddFakta() {}

    /** Samma laddkurva som {@code LADDKURVA} i ev-app.js: [från %, till %, andel av bilens toppeffekt]. */
    private static final double[][] KURVA = {{0, 50, 0.85}, {50, 80, 0.65}, {80, 90, 0.35}, {90, 100, 0.2}};

    /** Under den här andelen av bilens max är en station inte "nära max". */
    static final int NARA_MAX_PROCENT = 80;

    private static final Pattern TAL = Pattern.compile("\\d+(?:[.,]\\d+)?");
    private static final Pattern PASTAR_MAX = Pattern.compile(
            "(?:nära|nästan|utnyttja\\w*|matcha\\w*|motsvara\\w*)[^.!?]{0,60}(?:max|högsta|topp|fulla)",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    private static final Pattern NEKAR = Pattern.compile(
            "(?<!\\p{L})(?:inte|långt|aldrig)(?!\\p{L})", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    static int dcMinuter(CarSpec car, double fran, double till) {
        double timmar = 0;
        for (double[] del : KURVA) {
            double bit = Math.min(del[1], till) - Math.max(del[0], fran);
            if (bit > 0) timmar += car.batteryKwh() * bit / 100 / (car.maxDcKw() * del[2]);
        }
        return (int) Math.round(timmar * 60);
    }

    /** Laddboxens effekt: hemma finns sällan mer än 11 kW, även om bilen klarar 22. */
    private static double boxKw(CarSpec car) {
        return Math.min(11, car.maxAcKw());
    }

    static int boxMinuter(CarSpec car, double fran, double till) {
        return (int) Math.round(car.batteryKwh() * (till - fran) / 100 / boxKw(car) * 60);
    }

    private static boolean gar(CarSpec car) {
        return car.batteryKwh() > 0 && car.maxAcKw() > 0;
    }

    static String tid(int minuter) {
        int h = minuter / 60, m = minuter % 60;
        return h == 0 ? m + " min" : m == 0 ? h + " tim" : h + " tim " + m + " min";
    }

    private static String tal(double v) {
        return v == Math.floor(v) ? String.valueOf((long) v) : String.format(Locale.ROOT, "%.1f", v).replace('.', ',');
    }

    /** De enda siffror modellen får använda om bilen. Tom när batteriet är okänt. */
    static String rader(CarSpec car) {
        if (!gar(car)) return "";
        var sb = new StringBuilder();
        sb.append("- Batteri ").append(tal(car.batteryKwh())).append(" kWh, WLTP ").append(car.rangeKm())
          .append(" km, i verkligheten cirka ").append(Math.round(car.rangeKm() * 0.85)).append(" km\n");
        for (int[] spann : new int[][]{{0, 80}, {20, 80}, {0, 100}})
            sb.append("- Laddbox ").append(tal(boxKw(car))).append(" kW: ").append(spann[0]).append(" till ")
              .append(spann[1]).append(" % tar ").append(tid(boxMinuter(car, spann[0], spann[1]))).append("\n");
        if (car.maxDcKw() > 0)
            sb.append("- Snabbladdning med bilens max ").append(tal(car.maxDcKw())).append(" kW: 20 till 80 % tar cirka ")
              .append(tid(dcMinuter(car, 20, 80))).append("\n");
        return sb.toString();
    }

    /** Stationens effekt som andel av bilens max för den kontakten. */
    static int andelAvMax(CarSpec car, StationDto s) {
        double max = car.maxKwForType(arAc(s) ? "type2" : "ccs");
        return max > 0 ? (int) Math.round(s.maxEffKw() / max * 100) : 0;
    }

    static boolean arAc(StationDto s) {
        String typ = s.connectorType() == null ? "" : s.connectorType().toLowerCase(Locale.ROOT);
        return typ.contains("type 2") || typ.contains("type2");
    }

    /** Faktat om det bara bygger på räknade siffror, annars ett som gör det. */
    static String godkantFaktum(CarSpec car, String faktum) {
        if (faktum == null || faktum.isBlank()) return faktum;
        Set<String> kanda = siffror(car.name() + "\n" + rader(car));
        return kanda.containsAll(siffror(faktum)) ? faktum : raknatFaktum(car);
    }

    static String raknatFaktum(CarSpec car) {
        if (!gar(car)) return null;
        return "Med en laddbox på " + tal(boxKw(car)) + " kW tar det ungefär " + tid(boxMinuter(car, 20, 80))
                + " att ladda din " + car.name() + " från 20 till 80 %.";
    }

    private static Set<String> siffror(String text) {
        Set<String> ut = new HashSet<>();
        Matcher m = TAL.matcher(text);
        while (m.find()) ut.add(m.group().replace(',', '.').replaceFirst("\\.0+$", ""));
        return ut;
    }

    /** Sant när rådet säger att stationen når nära bilens max fast den inte gör det. */
    static boolean pastarFelMax(CarSpec car, List<StationDto> stations, String rad) {
        if (rad == null || stations.isEmpty()) return false;
        boolean pastar = false;
        for (String mening : rad.split("(?<=[.!?])\\s+"))
            if (PASTAR_MAX.matcher(mening).find() && !NEKAR.matcher(mening).find()) pastar = true;
        if (!pastar) return false;

        // Den rekommenderade stationen är den som nämns först i texten
        StationDto vald = stations.get(0);
        int forst = Integer.MAX_VALUE;
        for (StationDto s : stations) {
            int i = rad.indexOf(s.name());
            if (i >= 0 && i < forst) { forst = i; vald = s; }
        }
        return andelAvMax(car, vald) < NARA_MAX_PROCENT;
    }
}
