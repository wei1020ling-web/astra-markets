FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node . /app/
RUN mkdir -p /app/data && chown node:node /app/data
ENV HOST=0.0.0.0 PORT=8000
EXPOSE 8000
USER node
CMD ["node", "server.js"]
