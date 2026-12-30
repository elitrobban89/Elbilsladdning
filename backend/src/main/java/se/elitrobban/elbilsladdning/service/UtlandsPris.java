package se.elitrobban.elbilsladdning.service;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Räknar om laddpriser utomlands till svenska kronor.
 *
 * <p>Open Charge Map skriver priset som fri text i landets valuta. Appen läser första talet som svenska
 * kronor per kWh, så "5.9 kr/kWh" i Norge blev 5,90 svenska och "DC50:10kr+2.5kr/min" blev 50 kr per kWh.
 *
 * @author Robert Andersson Kopler
 */
final class UtlandsPris {

    /** Riksbankens kurser 2026-12-30. Priset skrivs alltid med "~", så en liten kursändring gör inget. */
    static final double NOK = 1.06, DKK = 1.50, EUR = 11.23;

    private static final String TAL = "(\\d+(?:[.,]\\d+)?)";
    private static final Pattern PRIS = Pattern.compile(TAL + "(?:\\s*[-–]\\s*" + TAL + ")?");
    /** Startavgift, minutpris och abonnemang går inte att skriva som ett pris per kWh. */
    private static final Pattern ANNAT = Pattern.compile("min|\\+|start|session|hour|time|abon|member|month|mån|mnd");

    private UtlandsPris() {}

    /** @return till exempel "~6,25 kr/kWh (5,90 norska kr)", "Gratis", eller tomt när priset inte går att läsa */
    static String tillKr(String text, String land) {
        String t = text == null ? "" : text.toLowerCase(Locale.ROOT);
        if (ANNAT.matcher(t).find()) return "";
        if (t.contains("free") || t.contains("gratis")) return "Gratis";

        double kurs;
        String valuta;
        if (t.contains("eur") || t.contains("€")) { kurs = EUR; valuta = "euro"; }
        else if (t.contains("nok") || (t.contains("kr") && "NO".equals(land))) { kurs = NOK; valuta = "norska kr"; }
        else if (t.contains("dkk") || (t.contains("kr") && "DK".equals(land))) { kurs = DKK; valuta = "danska kr"; }
        else return "";

        Matcher m = PRIS.matcher(t);
        if (!m.find()) return "";
        String lagst = m.group(1), hogst = m.group(2);
        if (m.find()) return "";   // flera priser: vi vet inte vilket som gäller
        double tal = tal(hogst != null ? hogst : lagst), kr = tal * kurs;
        if (kr < 0.5 || kr > 25) return "";
        return "~" + skriv(kr) + " kr/kWh (" + (hogst != null ? skriv(tal(lagst)) + "–" : "") + skriv(tal) + " " + valuta + ")";
    }

    private static double tal(String s) {
        return Double.parseDouble(s.replace(',', '.'));
    }

    private static String skriv(double d) {
        return String.format(Locale.ROOT, "%.2f", d).replace('.', ',');
    }
}
