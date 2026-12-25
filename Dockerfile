# One small server with one database file. Keep /data on a disk that survives restarts, and run a single copy.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/data/promptplay.db PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
RUN mkdir -p /data
EXPOSE 3000
CMD ["node", "server/index.js"]
