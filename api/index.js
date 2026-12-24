// Vercel serverless function: every /api/... request is sent here (see vercel.json).
// The Nest app is built once per warm instance and reused; nothing listens on a port and no
// timers or sockets run here. Live updates go through the Cloudflare worker (realtime/),
// and the daily job is called by that worker (GET /api/cron/daily).
require("reflect-metadata");
const { createApp } = require("../dist/app");

let ready = null;
function boot() {
  ready = createApp()
    .then(async (app) => {
      await app.init();
      return app.getHttpAdapter().getInstance();
    })
    .catch((error) => {
      ready = null; // next request tries again
      throw error;
    });
  return ready;
}

module.exports = async function handler(req, res) {
  try {
    const express = await (ready || boot());
    return express(req, res);
  } catch (error) {
    console.error("[api] start failed:", error);
    res.statusCode = 503;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ message: "Medixo API is starting or misconfigured. Try again." }));
  }
};
