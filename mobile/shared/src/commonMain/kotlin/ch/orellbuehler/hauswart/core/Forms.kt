package ch.orellbuehler.hauswart.core

/** True when one of the [fields] has an error: the section of a form that holds them has to be open then. */
fun anyErrorIn(
    errors: Map<String, String>,
    fields: Set<String>,
): Boolean = errors.keys.any { it in fields }

/** How many of the optional fields hold something other than their default, for the header of the closed section. */
fun countFilled(vararg changed: Boolean): Int = changed.count { it }
