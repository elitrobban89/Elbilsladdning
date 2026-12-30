package se.elitrobban.elbilsladdning.model;

import java.util.List;

/**
 * Hemresan i en tur och retur, räknad med det som är kvar i batteriet när man kommer fram.
 *
 * @param stops             laddstopp på hemvägen; avståndet räknas från destinationen
 * @param arrivalPct        batteri kvar när man är hemma igen
 * @param fullChargeEnough  sant när ett fullt batteri vid destinationen räcker hela vägen hem
 * @author Robert Andersson Kopler
 */
public record ReturnTrip(double totalDistanceKm, int stopsNeeded, List<RouteStop> stops,
                         int arrivalPct, boolean fullChargeEnough) {}
