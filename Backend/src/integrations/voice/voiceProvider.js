/**
 * Provider-independent voice integration interface.
 * Future adapters (e.g., Exotel, Twilio) should implement initiateCall().
 */
export class BaseVoiceProvider {
  getProviderName() {
    throw new Error('getProviderName() must be implemented by voice provider');
  }

  async initiateCall(_params) {
    throw new Error('initiateCall() must be implemented by voice provider');
  }
}
