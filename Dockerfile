FROM node:24-alpine

WORKDIR /app
COPY --chown=node:node src/ ./src/
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "src/server.mjs"]
