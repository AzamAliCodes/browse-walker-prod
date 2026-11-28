FROM node:22-slim
WORKDIR /app
COPY demo-sites ./demo-sites
ENV PORT=4004
EXPOSE 4004
CMD ["node", "demo-sites/evil/server.js"]
