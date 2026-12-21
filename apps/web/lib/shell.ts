/**
 * The cookie that remembers the rail on this device (spec 0008 AC-14). Read by the
 * server layout for the first paint, written by the shell. Kept out of the client
 * component file: a server component importing a constant from a "use client"
 * module gets a client reference, not the string.
 */
export const SIDEBAR_COOKIE = "pns_sidebar";
