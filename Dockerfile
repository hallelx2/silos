# syntax=docker/dockerfile:1
FROM oven/bun:1.5.0
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src
COPY web ./web
COPY migrations ./migrations

ENV PORT=4700
ENV DATABASE_PATH=/data/silos.sqlite
EXPOSE 4700
VOLUME /data

HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||4700)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "src/server.ts"]
