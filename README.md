# ArboDine Server (`arbodine-backend`)

Multi-tenant backend REST API for the **ArboDine** restaurant management platform, built with Node.js, Express, and MongoDB (Mongoose).

## Overview
- **Package:** `arbodine-backend` (`v1.0.0`)
- **Entrypoint:** `app.js` (default port: `8081`)
- **Process Manager:** PM2 (`ecosystem.config.js`, process name: `arbodine-backend`)
- **Production Domain:** `https://backend.arbodine.com`

## Prerequisites
- Node.js `>=14.0.0` (Node 20 LTS recommended)
- MongoDB Atlas / MongoDB cluster (`AdminDB`, `EmployeeDB`, `CustomerDB`, plus tenant DB connection)
- AWS Account (S3 bucket `arbodine-images`, SNS for OTP SMS, Route 53 for subdomain DNS, Lambda/SES for transactional emails)
- Firebase Admin SDK service account (`config/firebase-service-account.json` for project `arbordy-business-solutions`)

## Installation
```bash
npm install
```

## Environment Variables (`.env`)
Configure `.env` at the project root before running the server:
- **Databases:** `ADMIN_DB_URL`, `MONGODB_EMPLOYEE_URI`, `MONGODB_CUSTOMER_URI`, `MONGODB_CONNECTION_STRING`
- **Server & Security:** `PORT`, `JWT_KEY`, `PAYMENT_SECRET_ENC_KEY`, `IS_PRODUCTION`, `IS_LOCAL`
- **Domains & Routing:** `DOMAIN_NAME` (`arbodine.net`), `WEBSITE_DOMAIN_NAME` (`arbodine.com`), `HOSTED_ZONE_ID`, `WEBSITE_HOSTED_ZONE_ID`, `FRONTEND_CLOUDFRONT_URL`, `WEBSITE_FRONTEND_CLOUDFRONT_URL`
- **AWS & Emails:** `AWS_S3_BUCKET_NAME`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `PRODUCTION_SENDER`, `SANDBOX_SENDER`, `SUBSCRIPTION_EMAIL_LAMBDA_URL`, `LOGIN_EMAIL_LAMBDA_URL`, `SIGNUP_EMAIL_LAMBDA_URL`
- **WhatsApp Business API:** `WA_PHONE_NUMBER_ID`, `WA_MESSAGING_ACCOUNT_ID`, `WA_ACCESS_TOKEN`, `WA_API_VERSION`

## Scripts
- `npm run dev` — Run with Nodemon (`js,hbs,css` watch)
- `npm run server` — Run with Nodemon (`app.js`)
- `npm start` — Run with `pm2-runtime`
- `npm run lint` — Run ESLint (`--max-warnings=-1`)
- `npm test` — Run backend unit/integration tests (`node --test tests/*.test.js`)
- `npm run pm2:start` / `pm2:stop` / `pm2:restart` / `pm2:logs` — Manage PM2 process
