const EmployeeModel = require("../../../models/UserType/employee-model");
const DateTime = require("../../../models/Employee/Setting/datetime-model");
const JobHistory = require("../../../models/Employee/Profile/jobhistory-model");
const { deleteImageFromS3 } = require("../../../utils/s3Config-admin");
const { resolveEmployeeConnection } = require("../../../utils/dbConnectionResolvers");
const { generateSecureOtp, checkOtpSendCooldown, sendOtpSms } = require("../../../utils/smsOtpHelper");

const employeeDeleteAccountOtpStore = new Map();
const OTP_EXPIRY_TIME = 5 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [key, data] of employeeDeleteAccountOtpStore.entries()) {
        if (now > data.expiresAt) {
            employeeDeleteAccountOtpStore.delete(key);
        }
    }
}, 60000);

const formatPhoneNumber = (phone) => {
    if (!phone) return "";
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
        const { employeeId } = req.params;
        if (!employeeId) return res.status(400).json({ message: "Employee ID is required" });

        const empDb = await resolveEmployeeConnection(req);
        if (!empDb) return res.status(500).json({ message: "Employee database unavailable" });
        const Employee = EmployeeModel(empDb);
        const employee = await Employee.findOne({ _id: employeeId });
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        const phone = employee.phone;
        if (!phone || !phone.trim()) {
            return res.status(400).json({ message: "No registered phone number found for this account." });
        }

        const formattedPhone = formatPhoneNumber(phone);
        const normalizedKey = String(employeeId);
        const existingOtp = employeeDeleteAccountOtpStore.get(normalizedKey);
        const cooldown = checkOtpSendCooldown(existingOtp);
        if (cooldown) {
            return res.status(cooldown.status).json({ message: cooldown.message });
        }

        const otp = generateSecureOtp();
        const now = Date.now();
        const sendCount = existingOtp && existingOtp.expiresAt > now ? (existingOtp.sendCount || 1) + 1 : 1;
        employeeDeleteAccountOtpStore.set(normalizedKey, {
            otp,
            expiresAt: now + OTP_EXPIRY_TIME,
            lastSentAt: now,
            sendCount,
            attempts: 0,
            maxAttempts: 5,
            phone
        });

        const message = "ArboDine: " + otp + " is your verification code to delete your employee account. Valid for 5 minutes. Do not share this OTP with anyone.";
        const smsResult = await sendOtpSms({
            phoneNumber: formattedPhone,
            message,
            otpStore: employeeDeleteAccountOtpStore,
            otpKey: normalizedKey,
            logContext: "employee delete-account OTP",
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
        const { employeeId } = req.params;
        const { otp } = req.body || {};

        if (!employeeId) return res.status(400).json({ message: "Employee ID is required" });
        if (!otp) return res.status(400).json({ message: "Verification code is required" });

        const otpRegex = /^\d{6}$/;
        if (!otpRegex.test(String(otp).trim())) {
            return res.status(400).json({ message: "Invalid OTP format. OTP must be 6 digits." });
        }

        const normalizedKey = String(employeeId);
        const otpData = employeeDeleteAccountOtpStore.get(normalizedKey);
        if (!otpData) {
            return res.status(404).json({ message: "OTP not found or expired. Please request a new OTP." });
        }

        if (Date.now() > otpData.expiresAt) {
            employeeDeleteAccountOtpStore.delete(normalizedKey);
            return res.status(400).json({ message: "OTP has expired. Please request a new OTP." });
        }

        if (otpData.attempts >= otpData.maxAttempts) {
            employeeDeleteAccountOtpStore.delete(normalizedKey);
            return res.status(429).json({ message: "Maximum verification attempts exceeded. Please request a new OTP." });
        }

        if (String(otpData.otp) !== String(otp).trim()) {
            otpData.attempts += 1;
            return res.status(400).json({ message: "Incorrect OTP. Please check and try again." });
        }

        employeeDeleteAccountOtpStore.delete(normalizedKey);

        const empDb = await resolveEmployeeConnection(req);
        if (!empDb) return res.status(500).json({ message: "Employee database unavailable" });
        const Employee = EmployeeModel(empDb);
        const employee = await Employee.findOne({ _id: employeeId });
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        const employeeid = employee.employeeid;
        const profileUrl = employee.profileurl;

        const DateTimeModel = DateTime(empDb);
        const JobHistoryModel = JobHistory(empDb);

        if (profileUrl) {
            try {
                await deleteImageFromS3(profileUrl, "employee/profile");
                console.log("Employee profile image deleted from S3");
            } catch (error) {
                console.log("Error deleting employee profile image from S3:", error);
            }
        }

        const deletedJobHistory = await JobHistoryModel.deleteMany({ employeeid });
        const deletedDateTime = await DateTimeModel.deleteMany({ employeeid });
        await Employee.findByIdAndDelete(employeeId);

        return res.status(200).json({
            message: "Employee account and associated data deleted successfully",
            deletedData: {
                employee: 1,
                jobHistory: deletedJobHistory.deletedCount,
                datetimeSettings: deletedDateTime.deletedCount,
                profileImageDeleted: !!profileUrl
            }
        });
    } catch (error) {
        console.error("Error in verifyOtpAndDeleteAccount:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    sendDeleteAccountOtp,
    verifyOtpAndDeleteAccount,
};