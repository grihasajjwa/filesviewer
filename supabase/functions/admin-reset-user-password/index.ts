import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { isAdminRole, isUuid, passwordValidationError } from "./validation.ts";

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return jsonResponse({ error: "Not authenticated" }, 401);

    const requester = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data: userData, error: userError } = await requester.auth.getUser();
    if (userError || !userData?.user) return jsonResponse({ error: "Not authenticated" }, 401);

    const { data: roleData, error: roleError } = await requester
      .from("user_roles")
      .select("role")
      .eq("user_id", userData.user.id)
      .eq("role", "admin");

    if (roleError || !isAdminRole(roleData)) {
      return jsonResponse({ error: "Admin access required" }, 403);
    }

    const payload = await req.json().catch(() => ({})) as Record<string, unknown>;
    const targetUserId = payload.user_id;
    if (!isUuid(targetUserId)) return jsonResponse({ error: "A valid user ID is required" }, 400);

    const passwordError = passwordValidationError(payload.password);
    if (passwordError) return jsonResponse({ error: passwordError }, 400);

    // Keep the service-role client separate from the caller-token client so the
    // caller's Authorization header cannot override privileged Auth requests.
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { error: updateError } = await admin.auth.admin.updateUserById(targetUserId, {
      password: payload.password as string,
    });

    if (updateError) return jsonResponse({ error: updateError.message }, 400);
    return jsonResponse({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected error";
    return jsonResponse({ error: message }, 500);
  }
});