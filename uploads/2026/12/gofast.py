"""GoFast, AARO Appendix A Table I, pages 6-7. Run with Python 3 and matplotlib."""
from math import sin, cos, tan, radians, degrees
from pathlib import Path
import cmath

# Complex plane: east + i*north. Aircraft initially east, turning left.
def unit(angle):
    return cmath.exp(1j*radians(angle))

def solve(bank=14, az1=49, az2=57):
    dt, v = 13, 190
    w = 9.80665*tan(radians(bank))/v
    turn = degrees(w*dt)
    aircraft = v*(unit(turn)-1)/(1j*w) if w else v*dt
    p1 = 4*1852*cos(radians(29))*unit(az1)
    p2 = aircraft+3.4*1852*cos(radians(35))*unit(turn+az2)
    return (p2-p1)/dt

def main():
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    print(' clock   range     down     height    height')
    for t,n,a,h in [(4239,4,29,25000),(4252,3.4,35,25010)]:
        z=h*.3048-n*1852*sin(radians(a))
        print(f'{t:6} {n:5.1f} NM {a:6} deg {z:7.0f} m {z/.3048:8.0f} ft')
    print("turn (deg)",degrees(9.80665*tan(radians(14))*13/190))
    print("height sensitivity (m)",7408*(sin(radians(29.5))-sin(radians(29))))
    print('closure', .6*1852/13)
    raw=solve()
    print('relative to aircraft-altitude air',raw,abs(raw))
    jet=52*unit(90-255+180)
    low=30.9*unit(90-265+180)
    angles=list(range(361))
    fig,axes=plt.subplots(2,1,figsize=(8,6.8),layout='constrained')
    for ax in axes:
        ax.spines[['top','right','left','bottom']].set_visible(False)
        ax.grid(axis='y',color='#d3dee7')
        ax.tick_params(length=0,pad=6)
        ax.set_axisbelow(True)
    for offset,label,color in [(jet,'Ground speed','#006a77'),(jet-low,'Speed relative to local air','#a63d19')]:
        speeds=[abs(raw*unit(90-heading)+offset) for heading in angles]
        print(label, min(speeds),max(speeds))
        axes[0].plot(angles,speeds,lw=2.6,color=color,label=label)
    axes[0].legend(frameon=False,ncol=2,loc='upper center',fontsize=10)
    axes[0].set(xticks=range(0,361,60),xlim=(0,360),ylim=(0,90),ylabel='Speed (m/s)',xlabel='Assumed initial heading (degrees clockwise from north)')
    heights=list(range(0,20001,100))
    axes[1].plot(heights,[120*h/(25000-h) for h in heights],lw=2.6,color='#006a77')
    for h in [0,12500,13000,20000]:
        print(h,120*h/(25000-h))
    axes[1].scatter([13000],[130],color='#a63d19',zorder=4)
    axes[1].annotate('13,000 ft  /  130 m',xy=(13000,130),xytext=(4000,280),arrowprops={'arrowstyle':'->'})
    axes[1].set(xticks=range(0,20001,5000),xlabel='Fixed target height (ft)',ylabel='Sea intercept shift (m)')
    for ax,title in zip(axes,['Two observations, 13 seconds apart','Stationary target, 120 m of camera travel']):
        ax.set_title(title,loc='left',weight='bold',pad=12)
    fig.savefig(Path(__file__).with_suffix('.png'),dpi=180)
    for b in [13,14,15]:
        print('bank', b, abs(solve(b)), 'm/s')
    print('second azimuth 56.5, 57.5',abs(solve(14,49,56.5)),abs(solve(14,49,57.5)))

if __name__=='__main__':
    main()
