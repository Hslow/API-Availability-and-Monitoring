import { createApp } from "./app.js";

const PORT = Number(process.env.PORT ?? 5000);
// Loopback only by default: this service has no login, so it should not be reachable from the
// network unless you decide so. Docker sets HOST=0.0.0.0 because the container network needs it.
const HOST = process.env.HOST ?? "127.0.0.1";

createApp().listen(PORT, HOST, () => console.log(`Report service running on http://${HOST}:${PORT}`));
