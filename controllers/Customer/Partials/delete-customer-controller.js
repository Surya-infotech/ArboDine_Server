const CustomerModel = require("../../../models/UserType/customer-model");
const CustomerOrderSchema = require("../../../models/Customer/Order/order-model");
const ReviewSchema = require("../../../models/Customer/Order/review-model");
const DateTime = require("../../../models/Customer/Setting/datetime-model");
const { deleteImageFromS3 } = require("../../../utils/s3Config-admin");
const { resolveCustomerConnection } = require("../../../utils/dbConnectionResolvers");
const { generateSecureOtp, checkOtpSendCooldown, sendOtpSms } = require("../../../utils/smsOtpHelper");

const customerDeleteAccountOtpStore = new Map();
const OTP_EXPIRY_TIME = 5 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [key, data] of customerDeleteAccountOtpStore.entries()) {
        if (now > data.expiresAt) {
            customerDeleteAccountOtpStore.delete(key);
        }
    }
}, 60000);

const formatPhoneNumber = (phone) => {
    if (phone.startsWith("+")) {
        return phone.replace(/[^\d+]/g, "");
    }
    const cleaned = phone.replace(/\D/g, "");
    if (cleaned.length === 10) return "+1" + cleaned;
    if (cleaned.length === 11 && cleaned.startsWith("1")) return "+" + cleaned;
    return "+1" + cleaned;
};

const maskPhoneNumber = (phone) => {
    if (!phone) return "";
    const str = String(phone).trim();
    if (str.length <= 4) return str;
    const last4 = str.slice(-4);
    const maskedPrefix = str.slice(0, -4).replace(/[^\s+]/g, "*");
    return maskedPrefix + last4;
};

const sendDeleteAccountOtp = async (req, res) => {
    try {
        const { customerId } = req.params;
        if (!customerId) return res.status(400).json({ message: "Customer ID is required" });

        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const CustomerModelInstance = CustomerModel(customerDb);
        const customer = await CustomerModelInstance.findOne({ _id: customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found" });

        const phone = customer.phone;
        if (!phone || !phone.trim()) {
            return res.status(400).json({ message: "No registered phone number found for this account." });
        }

        const formattedPhone = formatPhoneNumber(phone);
        const normalizedKey = String(customerId);
        const existingOtp = customerDeleteAccountOtpStore.get(normalizedKey);
        const cooldown = checkOtpSendCooldown(existingOtp);
        if (cooldown) {
            return res.status(cooldown.status).json({ message: cooldown.message });
        }

        const otp = generateSecureOtp();
        const now = Date.now();
        const sendCount = existingOtp && existingOtp.expiresAt > now ? (existingOtp.sendCount || 1) + 1 : 1;
        customerDeleteAccountOtpStore.set(normalizedKey, {
            otp,
            expiresAt: now + OTP_EXPIRY_TIME,
            lastSentAt: now,
            sendCount,
            attempts: 0,
            maxAttempts: 5,
            phone
        });

        const message = `ArboDine: ${otp} is your verification code to delete your account. Valid for 5 minutes. Do not share this OTP with anyone.`;
        const smsResult = await sendOtpSms({
            phoneNumber: formattedPhone,
            message,
            otpStore: customerDeleteAccountOtpStore,
            otpKey: normalizedKey,
            logContext: "customer delete-account OTP",
        });
        if (!smsResult.ok) {
            return res.status(smsResult.status).json(smsResult.body);
        }

        return res.status(200).json({
            message: "Verification code sent to your registered phone number.",
            maskedPhone: maskPhoneNumber(phone),
            expiresIn: "5 minutes"
        });
    } catch (error) {
        console.error("Error in sendDeleteAccountOtp:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const verifyOtpAndDeleteAccount = async (req, res) => {
    try {
        const { customerId } = req.params;
        const { otp } = req.body || {};

        if (!customerId) return res.status(400).json({ message: "Customer ID is required" });
        if (!otp) return res.status(400).json({ message: "Verification code is required" });

        const otpRegex = /^\d{6}$/;
        if (!otpRegex.test(String(otp).trim())) {
            return res.status(400).json({ message: "Invalid OTP format. OTP must be 6 digits." });
        }

        const normalizedKey = String(customerId);
        const otpData = customerDeleteAccountOtpStore.get(normalizedKey);

        if (!otpData) {
            return res.status(404).json({ message: "OTP not found or expired. Please request a new OTP." });
        }

        if (Date.now() > otpData.expiresAt) {
            customerDeleteAccountOtpStore.delete(normalizedKey);
            return res.status(400).json({ message: "OTP has expired. Please request a new OTP." });
        }

        if (otpData.attempts >= otpData.maxAttempts) {
            customerDeleteAccountOtpStore.delete(normalizedKey);
            return res.status(400).json({ message: "Maximum verification attempts exceeded. Please request a new OTP." });
        }

        otpData.attempts += 1;

        if (String(otpData.otp) !== String(otp).trim()) {
            return res.status(400).json({ message: "Incorrect OTP. Please check and try again." });
        }

        customerDeleteAccountOtpStore.delete(normalizedKey);

        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const CustomerModelInstance = CustomerModel(customerDb);
        const customer = await CustomerModelInstance.findOne({ _id: customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found" });

        const customerid = customer.customerid;
        const customerProfileUrl = customer.profileurl;

        const CustomerOrderModel = customerDb.model("CustomerOrder", CustomerOrderSchema);
        const ReviewModel = customerDb.model("Review", ReviewSchema);
        const DateTimeModel = DateTime(customerDb);

        if (customerProfileUrl) {
            try {
                await deleteImageFromS3(customerProfileUrl, "customer/profile");
                console.log("Customer profile image deleted from S3");
            } catch (err) {
                console.log("Error deleting customer profile image from S3:", err);
            }
        }

        const deletedReviews = await ReviewModel.deleteMany({ customerid });
        const deletedOrders = await CustomerOrderModel.deleteMany({ customerid });
        const deletedDateTimeSettings = await DateTimeModel.deleteMany({ customerid });
        await CustomerModelInstance.findByIdAndDelete(customerId);

        return res.status(200).json({
            message: "Customer account and all associated data deleted successfully",
            deletedData: {
                customer: 1,
                orders: deletedOrders.deletedCount,
                reviews: deletedReviews.deletedCount,
                datetimeSettings: deletedDateTimeSettings.deletedCount,
                profileImageDeleted: !!customerProfileUrl
            }
        });
    } catch (error) {
        console.error("Error in verifyOtpAndDeleteAccount:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    sendDeleteAccountOtp,
    verifyOtpAndDeleteAccount
};