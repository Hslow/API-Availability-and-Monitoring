FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

EXPOSE 3000

# Lets `docker ps` / Compose report actual application health, not just "process is
# running" - a Node process can be alive but wedged (e.g. stuck on a bad startup path).
# Uses Node's own http client rather than curl/wget, neither of which ships on
# node:22-alpine, so no extra package install is needed just for the healthcheck.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/health', r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

CMD ["node", "src/server.js"]
