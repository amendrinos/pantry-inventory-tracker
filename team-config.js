/*
 * Pantry Inventory Tracker: which online storage a team shares through.
 *
 * With these empty, sharing is switched off: the app shows no sign-in and talks
 * to nothing. To turn it on, follow docs/SHARING_SETUP.md. Neither value is a
 * secret. Google designs them to be public, and firestore.rules is what decides
 * who can read or write anything.
 */
(typeof self !== "undefined" ? self : globalThis).PantryTeamConfig = {
  projectId: "pantry-tracker-eb8da",
  apiKey: "AIzaSyD_kkWH4-uSpVuorJeqR6eOA-upkqQFMPA",
};
