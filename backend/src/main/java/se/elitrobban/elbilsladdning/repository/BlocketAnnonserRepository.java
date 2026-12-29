package se.elitrobban.elbilsladdning.repository;

import org.springframework.data.jpa.repository.JpaRepository;
import se.elitrobban.elbilsladdning.model.BlocketAnnonser;

/** @author Robert Andersson Kopler */
public interface BlocketAnnonserRepository extends JpaRepository<BlocketAnnonser, String> {
}
