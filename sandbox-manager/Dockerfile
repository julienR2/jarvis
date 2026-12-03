# Dependencies are installed at build time: the manager sits on an internal
# network with no way out, so it could not fetch them at start.
FROM node:25-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY index.mjs ./
CMD ["node", "index.mjs"]
