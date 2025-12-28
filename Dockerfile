FROM node:16
WORKDIR /etc/axieproxy
COPY package*.json ./
RUN npm i
COPY . .
EXPOSE 9432
CMD [ "npm", "run", "proxy" ]
