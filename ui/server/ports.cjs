'use strict';

// Single source of truth for the two local ports shared by the API server and
// the Vite dev proxy. Env overrides are resolved here so both consumers agree.
const DEFAULT_API_PORT = 3456;
const DEFAULT_DEV_PORT = 5173;
const API_PORT = Number(process.env.PORT || DEFAULT_API_PORT);
const DEV_PORT = Number(process.env.VITE_DEV_PORT || DEFAULT_DEV_PORT);

module.exports = { API_PORT, DEV_PORT };
