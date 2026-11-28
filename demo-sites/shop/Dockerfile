FROM node:22-slim
WORKDIR /app
COPY demo-sites ./demo-sites
ENV PORT=4001
EXPOSE 4001
CMD ["node", "demo-sites/shop/server.js"]
