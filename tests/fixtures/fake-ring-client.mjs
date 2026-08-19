export class RingRestClient {
  constructor(options) {
    this.options = options;
    this.using2fa = false;
    this.promptFor2fa = "Enter the code from your authenticator app";
  }

  async getCurrentAuth() {
    if (this.options.password === "wrong-password") throw new Error("The Ring email or password was rejected.");
    this.using2fa = true;
    throw new Error("Two-factor authentication is required.");
  }

  async getAuth(code) {
    if (code !== "654321") throw new Error("The verification code was not accepted.");
    return { refresh_token: "test-refresh-token" };
  }

  clearTimeouts() {}
}
