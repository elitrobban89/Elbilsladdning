package se.elitrobban.elbilsladdning.service;

import se.elitrobban.elbilsladdning.model.CarSpec;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Elbilssiffror till chatten, uppslagna i databasen så att språkmodellen aldrig behöver minnas dem.
 *
 * <p>2026-12-30 svarade en chatt att Volvo EX30 och EX40 har 22 kW ombordladdare. Databasen säger 11.
 *
 * @author Robert Andersson Kopler
 */
final class ElbilsChattfakta {

    private ElbilsChattfakta() {}

    private static final Pattern KW = Pattern.compile("(?iu)(\\d{1,2})(?:[.,]\\d)?\\s*[-‐‑–]?\\s*kw(?!h)");
    private static final Pattern AC_ORD = Pattern.compile("(?iu)ombord|växelström|\\bac\\b|inbyggd|laddbox|hemma|destinationsladd");
    private static final Pattern BAST = Pattern.compile("(?iu)snabbast|högst|störst|bäst|vilka|vilken|finns");

    /** Ombordladdaren som frågan gäller, i kW. Null när frågan handlar om något annat. */
    static Integer acKrav(String text) {
        if (text == null) return null;
        boolean ac = AC_ORD.matcher(text).find();
        Integer krav = null;
        Matcher m = KW.matcher(text);
        while (m.find()) {
            int v = Integer.parseInt(m.group(1));
            // 22 kW är alltid växelström. Andra tal kräver att frågan säger det.
            if (v == 22 || ac && v >= 3 && v <= 22) krav = v;
        }
        return krav != null ? krav : Pattern.compile("(?iu)ombordladd|\\bac[- ]?ladd").matcher(text).find() && BAST.matcher(text).find() ? 22 : null;
    }

    /** Bilarna med minst så stor ombordladdare, de billigaste först. Tom när frågan inte gäller det. */
    static String acBlock(String text, List<CarSpec> bilar) {
        Integer krav = acKrav(text);
        if (krav == null || bilar == null || bilar.isEmpty()) return "";
        Map<String, List<CarSpec>> modeller = new LinkedHashMap<>();
        for (CarSpec b : bilar) if (kw(b) > 0) modeller.computeIfAbsent(modell(b.name()), k -> new ArrayList<>()).add(b);
        List<Map.Entry<String, List<CarSpec>>> traffar = modeller.entrySet().stream()
                .filter(e -> e.getValue().stream().anyMatch(b -> kw(b) >= krav))
                .sorted(Comparator.comparingInt(e -> e.getValue().stream().mapToInt(ElbilsChattfakta::pris).min().orElse(Integer.MAX_VALUE))).toList();
        StringBuilder sb = new StringBuilder("OMBORDLADDARE (AC) UR DATABASEN, svara bara ur den här listan:\n");
        if (traffar.isEmpty()) return sb.append("Ingen elbil i databasen har minst ").append(krav).append(" kW som standard.\n").toString();
        if (krav <= 11) return sb.append(traffar.size()).append(" av ").append(modeller.size()).append(" modeller har minst ").append(krav)
                .append(" kW. De flesta elbilar har 11 kW. Räkna inte upp bilar, fråga vilken modell det gäller.\n").toString();
        sb.append(traffar.size()).append(" modeller har minst ").append(krav).append(" kW som standard, billigast först:\n");
        for (var e : traffar) {
            List<CarSpec> med = e.getValue().stream().filter(b -> kw(b) >= krav).toList();
            sb.append("- ").append(e.getKey());
            if (med.size() < e.getValue().size()) sb.append(", bara versionerna ").append(String.join(", ", med.stream()
                    .map(b -> b.name().substring(Math.min(b.name().length(), e.getKey().length())).strip()).toList()));
            sb.append("\n");
        }
        return sb.append("Nämn åtta av dem, säg hur många modeller som finns och att resten går att se i bilväljaren. Alla andra elbilar i databasen har en")
                .append(" svagare ombordladdare. Skriv aldrig att en bil utanför listan har ").append(krav).append(" kW, inte heller Volvo EX30 eller EX40.")
                .append(" Vissa bilar har kunnat fås med det som tillval, men det står inte i databasen: be användaren kontrollera utrustningslistan.\n").toString();
    }

    private static double kw(CarSpec b) { return b.maxAcKw(); }

    /** Okänt pris sorteras sist. */
    private static int pris(CarSpec b) { int p = b.priceKr(); return p > 0 ? p : Integer.MAX_VALUE; }

    /** Märke och modell: "Smart #1 Pro+" blir "Smart #1", "Tesla Model 3 RWD" blir "Tesla Model 3". */
    static String modell(String namn) {
        String[] o = namn.trim().split("\\s+");
        int n = Math.min(o.length, o.length > 2 && o[1].matches("(?i)model|ioniq|atto|ora|vf|id\\.|range|automobiles|air|proace") ? 3 : o[0].matches("(?i)mg\\d") ? 1 : 2);
        return String.join(" ", java.util.Arrays.copyOf(o, n));
    }
}
