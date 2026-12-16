import { StandardTracer } from "@devopsplaybook.io/otel-utils";
import {
  AuthGetConfig,
  AuthSetOTel,
  createLoginCodesStoreCommonUtils,
  LoginCodesOptionsFromConfig,
  UserPasswordCheckPassword,
  UsersApiTokensDataSetOTel,
  UsersDataSetOTel,
  UsersDataGet,
  type UsersRoutesOptions,
} from "@devopsplaybook.io/common-utils";

/** Registers the OTel tracers of every common-utils auth/users module. */
export function AuthWiringSetOTel(tracer: StandardTracer): void {
  AuthSetOTel(tracer);
  UsersDataSetOTel(tracer);
  UsersApiTokensDataSetOTel(tracer);
}

/**
 * Login-code routes need the password hash to verify step-up approvals, but
 * the live approver projection deliberately omits it. Reload the full user
 * before checking the password when the feature is enabled.
 */
export function UsersRoutesOptionsBuild(): UsersRoutesOptions {
  const loginCodeSettings = LoginCodesOptionsFromConfig(AuthGetConfig());
  if (!loginCodeSettings.enabled) {
    return {};
  }
  return {
    loginCodes: {
      store: createLoginCodesStoreCommonUtils(),
      verifyPassword: async (approver, password) => {
        const user = await UsersDataGet(undefined, approver.id);
        return user
          ? UserPasswordCheckPassword(undefined, user, password)
          : false;
      },
    },
  };
}
