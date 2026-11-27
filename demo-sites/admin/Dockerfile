FROM node:22-slim
WORKDIR /app
COPY demo-sites ./demo-sites
ENV PORT=4003
EXPOSE 4003
CMD ["node", "demo-sites/admin/server.js"]
