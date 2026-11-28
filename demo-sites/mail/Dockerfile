FROM node:22-slim
WORKDIR /app
COPY demo-sites ./demo-sites
ENV PORT=4002
EXPOSE 4002
CMD ["node", "demo-sites/mail/server.js"]
