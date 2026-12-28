"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildOtpSmsParams,
    mapSnsErrorResponse,
    sendOtpSms,
} = require("../utils/smsOtpHelper");

test("buildOtpSmsParams sets Transactional SMSType and optional DLT attributes", () => {
    const basic = buildOtpSmsParams({
        phoneNumber: "+919028376829",
        message: "ArboDine: 123456 is your OTP.",
        env: {},
    });

    assert.equal(basic.PhoneNumber, "+919028376829");
    assert.equal(basic.Message, "ArboDine: 123456 is your OTP.");
    assert.deepEqual(basic.MessageAttributes, {
        "AWS.SNS.SMS.SMSType": {
            DataType: "String",
            StringValue: "Transactional",
        },
    });

    const withDlt = buildOtpSmsParams({
        phoneNumber: "+919028376829",
        message: "ArboDine: 123456 is your OTP.",
        env: {
            AWS_SNS_SENDER_ID: "ARBODN",
            AWS_SNS_ENTITY_ID: "1234567890123456",
            AWS_SNS_TEMPLATE_ID: "9876543210987654",
        },
    });

    assert.deepEqual(withDlt.MessageAttributes["AWS.SNS.SMS.SenderID"], {
        DataType: "String",
        StringValue: "ARBODN",
    });
    assert.deepEqual(withDlt.MessageAttributes["AWS.MM.SMS.EntityId"], {
        DataType: "String",
        StringValue: "1234567890123456",
    });
    assert.deepEqual(withDlt.MessageAttributes["AWS.MM.SMS.TemplateId"], {
        DataType: "String",
        StringValue: "9876543210987654",
    });
});

test("mapSnsErrorResponse maps SNS error codes safely without exposing internals", () => {
    assert.equal(mapSnsErrorResponse({ name: "InvalidParameter" }).status, 400);
    assert.equal(mapSnsErrorResponse({ name: "OptedOut" }).status, 400);
    assert.equal(mapSnsErrorResponse({ name: "Throttling" }).status, 429);
    assert.equal(mapSnsErrorResponse({ name: "AuthorizationError" }).status, 500);
    assert.equal(mapSnsErrorResponse({ message: "Network failure" }).status, 500);
});

test("sendOtpSms keeps OTP entry on success and deletes it on SNS failure", async () => {
    const store = new Map([["+919028376829", { otp: "654321" }]]);
    const okClient = {
        send: async (cmd) => {
            assert.equal(cmd.input.PhoneNumber, "+919028376829");
            return { MessageId: "msg-1" };
        },
    };

    const okResult = await sendOtpSms({
        phoneNumber: "+919028376829",
        message: "ArboDine: 654321",
        otpStore: store,
        otpKey: "+919028376829",
        client: okClient,
    });
    assert.equal(okResult.ok, true);
    assert.equal(store.has("+919028376829"), true);

    const failClient = {
        send: async () => {
            const err = new Error("Throttled");
            err.name = "Throttling";
            throw err;
        },
    };

    const failResult = await sendOtpSms({
        phoneNumber: "+919028376829",
        message: "ArboDine: 654321",
        otpStore: store,
        otpKey: "+919028376829",
        client: failClient,
    });
    assert.equal(failResult.ok, false);
    assert.equal(failResult.status, 429);
    assert.equal(store.has("+919028376829"), false);
});
