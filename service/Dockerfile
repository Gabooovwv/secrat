FROM node:22-alpine AS sdk
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src src
COPY tsconfig.json ./
RUN ./node_modules/.bin/tsc

FROM node:22-alpine
WORKDIR /app/service
COPY service/package.json service/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit
COPY --from=sdk /build/dist /app/dist
COPY --from=sdk /build/package.json /app/package.json
COPY service/*.mjs service/schema.sql ./
COPY service/public public
ENV HOST=0.0.0.0 PORT=4180
USER node
EXPOSE 4180
CMD ["node","server.mjs"]
