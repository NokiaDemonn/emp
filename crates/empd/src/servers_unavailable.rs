use emp_protocol::{DevServer, RpcError, ServersKillParams, ServersKillResult, codes};

use crate::state::State;

fn unavailable() -> RpcError {
    RpcError {
        code: codes::UNSUPPORTED,
        message: "Dev server inspection and stopping are unavailable on Windows.".into(),
        data: None,
    }
}

pub async fn list(_: &State) -> Result<Vec<DevServer>, RpcError> {
    Err(unavailable())
}

pub async fn kill(_: &State, _: ServersKillParams) -> Result<ServersKillResult, RpcError> {
    Err(unavailable())
}
