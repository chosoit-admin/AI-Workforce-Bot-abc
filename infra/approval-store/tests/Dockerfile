FROM node:22-alpine
WORKDIR /tests
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY approval-store.test.mjs ./
CMD ["node", "--test", "approval-store.test.mjs"]
