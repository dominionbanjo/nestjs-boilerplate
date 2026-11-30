# ---- build stage -----------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app

# Install all dependencies (dev deps are needed for the compiler and prisma CLI).
COPY package*.json ./
RUN npm ci

COPY . .
RUN npx prisma generate && npm run build

# ---- runtime stage ---------------------------------------------------------
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma

# Regenerate for this platform (the query engine is platform-specific).
RUN npx prisma generate

EXPOSE 4000
CMD ["node", "dist/main.js"]
