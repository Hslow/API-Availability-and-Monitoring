import { createApp } from "./app.js";

const PORT = Number(process.env.PORT ?? 5000);
// server settings
const HOST = process.env.HOST ?? "127.0.0.1";

createApp().listen(PORT, HOST, () => console.log(`Report service running on http://${HOST}:${PORT}`));
