// Pony Pay offline probe: synthetic credentials, native test host only.
#[contract]
struct ProbePasskeyVerifier;

#[contractimpl]
impl Verifier for ProbePasskeyVerifier {
    type KeyData = Bytes;
    type SigData = Bytes;

    fn verify(e: &Env, payload: Bytes, key: Bytes, proof: Bytes) -> bool {
        use soroban_sdk::xdr::FromXdr;
        use crate::verifiers::{utils::extract_from_bytes, webauthn};
        let public: BytesN<65> = extract_from_bytes(e, &key, 0..65).unwrap();
        webauthn::verify(e, &payload, &public, &webauthn::WebAuthnSigData::from_xdr(e, &proof).unwrap())
    }

    fn canonicalize_key(e: &Env, key: Bytes) -> Bytes {
        crate::verifiers::webauthn::canonicalize_key(e, &key)
    }

    fn batch_canonicalize_key(e: &Env, keys: Vec<Bytes>) -> Vec<Bytes> {
        crate::verifiers::webauthn::batch_canonicalize_key(e, &keys)
    }
}

fn pony_passkey_signature(e: &Env, key: &p256::ecdsa::SigningKey, payload: &BytesN<32>) -> Bytes {
    use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature};
    use soroban_sdk::xdr::ToXdr;
    use crate::verifiers::{utils::base64_url_encode, webauthn::WebAuthnSigData};
    let mut encoded = [0; 43];
    base64_url_encode(&mut encoded, &payload.to_array());
    let challenge = std::str::from_utf8(&encoded).unwrap();
    let client_json = std::format!(r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"https://fixture.example.test","crossOrigin":false}}"#);
    let client_data = Bytes::from_slice(e, client_json.as_bytes());
    let rp_hash = e.crypto().sha256(&Bytes::from_slice(e, b"fixture.example.test"));
    let mut auth = [0u8; 37];
    auth[..32].copy_from_slice(&rp_hash.to_array());
    auth[32] = 5;
    let authenticator_data = Bytes::from_array(e, &auth);
    let mut signed = authenticator_data.clone();
    signed.extend_from_array(&e.crypto().sha256(&client_data).to_array());
    let signature: Signature = key.sign_prehash(&e.crypto().sha256(&signed).to_array()).unwrap();
    let signature = signature.normalize_s().unwrap_or(signature);
    WebAuthnSigData { client_data, authenticator_data,
        signature: BytesN::from_array(e, &signature.to_bytes().into()) }.to_xdr(e)
}

fn pony_passkey_run(other_signer: bool, wrong_network: bool, removed_rule: bool) -> bool {
    let e = Env::default();
    let key = p256::ecdsa::SigningKey::from_slice(&[7; 32]).unwrap();
    let public = Bytes::from_slice(&e, key.verifying_key().to_encoded_point(false).as_bytes());
    let verifier = e.register(ProbePasskeyVerifier, ());
    let passkey = Signer::External(verifier, public);
    let (account, probe, rule_id) = register_account(&e, &passkey);
    let root = ping_invocation(&e, &probe, &account);
    let digest = account_preimage(&e, &account, rule_id, &root).digest(&e);
    let (signer, proof) = if other_signer {
        let (other, privkey) = external_signer(&e);
        (other, sign(&e, &privkey, &digest))
    } else {
        let challenge = if wrong_network {
            let foreign = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
                network_id: XdrHash([9; 32]),
                nonce: ACCOUNT_NONCE,
                signature_expiration_ledger: EXPIRATION_LEDGER,
                invocation: root.clone(),
            });
            let xdr = foreign.to_xdr(Limits::none()).unwrap();
            let foreign_payload = e.crypto().sha256(&Bytes::from_slice(&e, &xdr)).to_bytes();
            AuthDigestPreimage {
                account: account.clone(),
                signature_payload: foreign_payload,
                context_rule_ids: vec![&e, rule_id],
            }.digest(&e)
        } else { digest };
        (passkey, pony_passkey_signature(&e, &key, &challenge))
    };
    if removed_rule {
        e.as_contract(&account, || crate::smart_account::remove_context_rule(&e, rule_id));
    }
    e.set_auths(&[account_entry(&e, &account, &signer, proof, rule_id, root)]);
    ProbeClient::new(&e, &probe).try_ping(&account).is_ok()
}

#[test]
fn pony_reference_mandatory_passkey_context() {
    assert!(pony_passkey_run(false, false, false));
    assert!(!pony_passkey_run(true, false, false));
    assert!(!pony_passkey_run(false, true, false));
    assert!(!pony_passkey_run(false, false, true));
}
