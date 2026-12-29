"use strict";

const crypto = require("crypto");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");

let cachedSnsClient = null;
let cachedClientSignature = "";

/**
 * Generate a cryptographically random 6-digit OTP string.
 */
const generateSecureOtp = () => {
    return crypto.randomInt(100000, 1000000).toString();
};

/**
 * Enforce resend cooldown and max send cap on an active OTP store entry.
 * Returns null if sending is allowed, or `{ status, retryAfterSeconds, message }` if throttled.
 */
const checkOtpSendCooldown = (existingEntry, { cooldownMs = 30000, maxResend = 5 } = {}) => {
    if (!existingEntry) return null;

    const now = Date.now();
    if (existingEntry.expiresAt && now > existingEntry.expiresAt) {
        return null;
    }

    const elapsed = now - (existingEntry.lastSentAt || 0);
    if (elapsed < cooldownMs) {
        const waitSeconds = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
        return {
            status: 429,
            retryAfterSeconds: waitSeconds,
            message: `Please wait ${waitSeconds} second(s) before requesting another OTP.`,
        };
    }

    if ((existingEntry.sendCount || 0) >= maxResend) {
        return {
            status: 429,
            retryAfterSeconds: Math.max(1, Math.ceil((existingEntry.expiresAt - now) / 1000)),
            message: "SMS sending rate limit exceeded. Please try again later.",
        };
    }

    return null;
};

/**
 * Return a shared AWS SNS client configured from environment variables.
 */
const getDefaultSnsClient = (env = process.env) => {
    const region = String(env.AWS_REGION || "").trim();
    const accessKeyId = String(env.AWS_ACCESS_KEY_ID || "").trim();
    const secretAccessKey = String(env.AWS_SECRET_ACCESS_KEY || "").trim();
    const signature = `${region}|${accessKeyId}|${Boolean(secretAccessKey)}`;

    if (!cachedSnsClient || cachedClientSignature !== signature) {
        const config = {};
        if (region) config.region = region;
        if (accessKeyId && secretAccessKey) {
            config.credentials = { accessKeyId, secretAccessKey };
        }
        cachedSnsClient = new SNSClient(config);
        cachedClientSignature = signature;
    }

    return cachedSnsClient;
};

/**
 * Build AWS SNS PublishCommand parameters for transactional OTP SMS delivery,
 * including optional India DLT / Sender ID attributes when configured.
 */
const buildOtpSmsParams = ({ phoneNumber, message, env = process.env }) => {
    const messageAttributes = {
        "AWS.SNS.SMS.SMSType": {
            DataType: "String",
            StringValue: "Transactional",
        },
    };

    const senderId = String(env.AWS_SNS_SENDER_ID || "").trim();
    const entityId = String(env.AWS_SNS_ENTITY_ID || env.AWS_MM_SMS_ENTITY_ID || "").trim();
    const templateId = String(env.AWS_SNS_TEMPLATE_ID || env.AWS_MM_SMS_TEMPLATE_ID || "").trim();

    if (senderId) {
        messageAttributes["AWS.SNS.SMS.SenderID"] = {
            DataType: "String",
            StringValue: senderId,
        };
    }
    if (entityId) {
        messageAttributes["AWS.MM.SMS.EntityId"] = {
            DataType: "String",
            StringValue: entityId,
        };
    }
    if (templateId) {
        messageAttributes["AWS.MM.SMS.TemplateId"] = {
            DataType: "String",
            StringValue: templateId,
        };
    }

    return {
        PhoneNumber: phoneNumber,
        Message: message,
        MessageAttributes: messageAttributes,
    };
};

/**
 * Map AWS SNS exceptions to safe public HTTP responses without leaking OTPs.
 */
const mapSnsErrorResponse = (snsError = {}) => {
    const code = snsError.name || snsError.code || snsError.Error?.Code || "";
    const errMsg = String(snsError.Error?.Message || snsError.message || "");

    if (code === "AuthorizationError" || code === "AccessDeniedException") {
        return {
            status: 500,
            body: {
                message: "SMS service is not properly configured. Please contact administrator.",
            },
        };
    }
    if (code === "InvalidParameter" || code === "InvalidParameterException") {
        return {
            status: 400,
            body: {
                message: "Invalid phone number. Please provide a valid phone number with country code.",
            },
        };
    }
    if (code === "OptedOut") {
        return {
            status: 400,
            body: {
                message: "This phone number has opted out of receiving SMS messages.",
            },
        };
    }
    if (code === "Throttling" || code === "ThrottlingException") {
        return {
            status: 429,
            body: {
                message: "SMS sending rate limit exceeded. Please try again later.",
            },
        };
    }
    if (/sandbox|verified destination/i.test(errMsg)) {
        return {
            status: 503,
            body: {
                message: "SMS service is currently in sandbox mode for this phone number. Please verify the number or try again later.",
            },
        };
    }

    return {
        status: 500,
        body: {
            message: "Failed to send OTP. Please try again later.",
        },
    };
};

/**
 * Dispatch an OTP SMS via AWS SNS and roll back any pending OTP entry on failure.
 */
const sendOtpSms = async ({
    phoneNumber,
    message,
    otpStore,
    otpKey,
    client,
    env = process.env,
    logContext = "OTP SMS",
}) => {
    const params = buildOtpSmsParams({ phoneNumber, message, env });
    const sns = client || getDefaultSnsClient(env);

    try {
        await sns.send(new PublishCommand(params));
        return { ok: true };
    } catch (snsError) {
        console.error(`[SNS] Error sending ${logContext}:`, snsError.message || snsError);
        if (otpStore && otpKey !== undefined) {
            otpStore.delete(otpKey);
        }
        const mapped = mapSnsErrorResponse(snsError);
        return { ok: false, ...mapped };
    }
};

module.exports = {
    generateSecureOtp,
    checkOtpSendCooldown,
    buildOtpSmsParams,
    mapSnsErrorResponse,
    sendOtpSms,
};
