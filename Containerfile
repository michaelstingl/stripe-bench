FROM oven/bun:1-alpine
WORKDIR /srv
COPY src/ ./src/
COPY examples/ ./examples/
ENV PORT=8420
EXPOSE 8420
CMD ["bun", "src/server.ts", "--catalogue", "examples/catalogue.json"]
