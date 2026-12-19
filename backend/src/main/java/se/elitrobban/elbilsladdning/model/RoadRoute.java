package se.elitrobban.elbilsladdning.model;

/**
 * En körväg som punkter med hur långt man kört vid varje punkt.
 *
 * <p>{@code kmFromStart} är skalad så att sista punkten ligger på vägens uppgivna längd.
 *
 * @author Robert Andersson Kopler
 */
public record RoadRoute(double[] lats, double[] lons, double[] kmFromStart) {

    /** Platsen på vägen närmast en punkt: hur långt från start, och hur långt från vägen. */
    public record Position(double alongKm, double offRoadKm) {}

    /** @param points {@code [lat, lon]} i körordning, minst två */
    public static RoadRoute of(double[][] points, double lengthKm) {
        int n = points.length;
        double[] lats = new double[n], lons = new double[n], km = new double[n];
        for (int i = 0; i < n; i++) {
            lats[i] = points[i][0];
            lons[i] = points[i][1];
            if (i > 0) km[i] = km[i - 1] + haversine(lats[i - 1], lons[i - 1], lats[i], lons[i]);
        }
        double scale = km[n - 1] > 0 ? lengthKm / km[n - 1] : 1;
        for (int i = 0; i < n; i++) km[i] *= scale;
        return new RoadRoute(lats, lons, km);
    }

    /** Rak linje mellan två platser, för när vägtjänsten inte svarar. */
    public static RoadRoute straight(double startLat, double startLon, double endLat, double endLon, double lengthKm) {
        int n = 201;
        double[][] points = new double[n][];
        for (int i = 0; i < n; i++) {
            double f = i / (double) (n - 1);
            points[i] = new double[]{startLat + f * (endLat - startLat), startLon + f * (endLon - startLon)};
        }
        return of(points, lengthKm);
    }

    public double totalKm() {
        return kmFromStart[kmFromStart.length - 1];
    }

    /** {@code [lat, lon]} så många kilometer från start. */
    public double[] pointAt(double km) {
        for (int i = 1; i < kmFromStart.length; i++) {
            if (kmFromStart[i] < km) continue;
            double leg = kmFromStart[i] - kmFromStart[i - 1];
            double f = leg > 0 ? Math.max(0, (km - kmFromStart[i - 1]) / leg) : 0;
            return new double[]{lats[i - 1] + f * (lats[i] - lats[i - 1]), lons[i - 1] + f * (lons[i] - lons[i - 1])};
        }
        return new double[]{lats[lats.length - 1], lons[lons.length - 1]};
    }

    public Position nearest(double lat, double lon) {
        int best = 0;
        double bestKm = Double.MAX_VALUE;
        for (int i = 0; i < lats.length; i++) {
            double d = haversine(lat, lon, lats[i], lons[i]);
            if (d < bestKm) { bestKm = d; best = i; }
        }
        return new Position(kmFromStart[best], bestKm);
    }

    public static double haversine(double lat1, double lon1, double lat2, double lon2) {
        final double R = 6371.0;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLon = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                 + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                   * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }
}
