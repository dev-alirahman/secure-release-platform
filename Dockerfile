FROM node:24-alpine

RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
        /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

WORKDIR /app
COPY --chown=node:node src/ ./src/
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "src/server.mjs"]
