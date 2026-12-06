"""Start the Alpha workstation on a local port with the user's own data."""
import argparse
import os
from pathlib import Path
import socket
from uuid import uuid4
import uvicorn
from workbench.common import load_json, save_json
from workbench.server import create_app


def main():
    parser = argparse.ArgumentParser()
    home = Path(os.getenv("LOCALAPPDATA") or Path.home()/".local"/"share")
    parser.add_argument("--state", type=Path)
    parser.add_argument("--demo", action="store_true", help="Open an isolated synthetic example workspace")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--ready-file", type=Path)
    parser.add_argument("--instance", default=uuid4().hex)
    args = parser.parse_args()
    state = (args.state or home/("QuantWorkbenchDemo" if args.demo else "QuantWorkbenchDesktop")).resolve()
    if args.demo:
        from workbench.demo import seed_demo
        seed_demo(state)
    app = create_app(state, instance=args.instance)
    app.state.demo = args.demo
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1",args.port))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}"
        connection = {"base_url":url,"instance":args.instance}
        project_link = state / "strategies" / "connection.json"
        save_json(project_link, connection)
        if args.ready_file:
            save_json(args.ready_file, connection)
        print(f"Alpha 工作台  {url}   {state}",flush=True)
        try:
            uvicorn.Server(uvicorn.Config(app,log_level="warning",access_log=False)).run(sockets=[sock])
        finally:
            if load_json(project_link,{}) == connection:
                project_link.unlink(missing_ok=True)


if __name__ == "__main__":
    main()


