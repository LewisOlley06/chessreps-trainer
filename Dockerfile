FROM node:20-bookworm-slim

# Install build tools for better-sqlite3 and native Stockfish engine
RUN apt-get update && apt-get install -y --no-install-recommends \
    stockfish \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Debian installs stockfish into /usr/games
ENV PATH="/usr/games:${PATH}"
ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/app/data/chessreps.db

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server.js ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
